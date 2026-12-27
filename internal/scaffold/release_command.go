package scaffold

import (
	"context"
	"crypto/ed25519"
	"crypto/sha256"
	"encoding/base64"
	"errors"
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"time"
)

type releaseApproval struct {
	ID, Project, Action, Environment, Artifact, Runner, Commit string
	Expires                                                    time.Time
}

func (p project) release(action, artifact, packet string, dry bool, out io.Writer) error {
	var envelope struct{ Approval, Signature []byte }
	var a releaseApproval
	invalid := errors.New("untrusted or invalid release approval")
	key, err := base64.StdEncoding.DecodeString(os.Getenv("KIMEPOP_RELEASE_KEY"))
	if err != nil || len(key) != ed25519.PublicKeySize {
		return invalid
	}
	raw, err := readExtensionFile(packet)
	if err != nil || decodeExtension(raw, &envelope) != nil || !ed25519.Verify(key, append([]byte("kimepop-release-v1\x00"), envelope.Approval...), envelope.Signature) || decodeExtension(envelope.Approval, &a) != nil {
		return invalid
	}
	if !pathRE.MatchString(a.ID) || !pathRE.MatchString(a.Environment) || !pathRE.MatchString(a.Project) || a.Project != p.Name || a.Action != action || !a.Expires.After(time.Now()) || !regexp.MustCompile("^[0-9a-f]{40}([0-9a-f]{24})?$").MatchString(a.Commit) {
		return invalid
	}
	runner := os.Getenv("KIMEPOP_RELEASE_RUNNER")
	if !filepath.IsAbs(runner) {
		return errors.New("configure an absolute release runner path")
	}
	// Never invoke the original files after verification. Stage exactly the
	// reviewed bytes, in a directory without any project files.
	stage, err := os.MkdirTemp("", "kimepop-release-*")
	if err != nil {
		return err
	}
	defer os.RemoveAll(stage)
	executable := filepath.Join(stage, "runner")
	bundle := filepath.Join(stage, "artifact")
	if err = stageReleaseFile(runner, executable, a.Runner, 0700); err != nil {
		return err
	}
	if err = stageReleaseFile(artifact, bundle, a.Artifact, 0600); err != nil {
		return err
	}
	if dry {
		fmt.Fprintln(out, "verified plan", action, a.Project, a.Environment, a.Commit, a.ID, a.Artifact)
		return nil
	}
	input, err := os.Open(bundle)
	if err != nil {
		return err
	}
	defer input.Close()
	if !a.Expires.After(time.Now()) {
		return invalid
	}
	ctx, cancel := context.WithDeadline(context.Background(), a.Expires)
	defer cancel()
	c := exec.CommandContext(ctx, executable, action, a.Project, a.Environment, a.ID, a.Commit, a.Artifact)
	c.Dir = stage
	c.Env = []string{}
	c.Stdin = input
	if err = c.Run(); err != nil {
		return errors.New("release runner failed, reconcile the approval ID before retrying")
	}
	fmt.Fprintln(out, "runner succeeded", action, a.Project, a.Environment, a.Commit, a.ID, a.Artifact)
	return nil
}

func stageReleaseFile(src, dst, digest string, mode os.FileMode) error {
	invalid := errors.New("invalid release input or digest mismatch")
	info, err := os.Lstat(src)
	if err != nil || !info.Mode().IsRegular() || info.Size() == 0 || mode == 0700 && info.Mode().Perm()&0111 == 0 {
		return invalid
	}
	f, err := os.Open(src)
	if err != nil {
		return invalid
	}
	defer f.Close()
	local, err := os.OpenFile(dst, os.O_CREATE|os.O_WRONLY|os.O_EXCL, mode)
	if err != nil {
		return err
	}
	hash := sha256.New()
	_, err = io.Copy(io.MultiWriter(local, hash), f)
	if local.Close() != nil || err != nil || fmt.Sprintf("%x", hash.Sum(nil)) != digest {
		return invalid
	}
	return nil
}
