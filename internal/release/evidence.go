// Package release verifies a project from a clean Git tree and signs
// a reproducible build manifest. It grants no deployment authorization.
package release

import (
	"bytes"
	"crypto/ed25519"
	"crypto/sha1"
	"crypto/sha256"
	"debug/buildinfo"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"time"

	"golang.org/x/mod/semver"
)

type Manifest struct {
	Project      string   `json:"project"`
	Version      string   `json:"version"`
	Commit       string   `json:"commit"`
	RevisionTime string   `json:"revisionTime"`
	GeneratedBy  string   `json:"generatedBy"`
	Target       string   `json:"target"`
	Toolchain    string   `json:"toolchain"`
	Source       string   `json:"sourceSHA256"`
	Binary       string   `json:"binarySHA256"`
	Inventory    string   `json:"inventorySHA256"`
	Checks       []string `json:"checks"`
}
type Project struct{ Root, Name, Generator string }

func hash(data []byte) string   { return fmt.Sprintf("%x", sha256.Sum256(data)) }
func formatted(data any) []byte { b, _ := json.MarshalIndent(data, "", "  "); return append(b, '\n') }
func fingerprint(path string) (string, error) {
	info, err := os.Lstat(path)
	if err != nil || !info.Mode().IsRegular() {
		return "", errors.New("expected regular artifact")
	}
	f, err := os.Open(path)
	if err != nil {
		return "", err
	}
	defer f.Close()
	h := sha256.New()
	if _, err = io.Copy(h, f); err != nil {
		return "", err
	}
	return fmt.Sprintf("%x", h.Sum(nil)), nil
}

// In particular, never pass signing material or service credentials to
// the generated service tests or to the underlying build tools.
func tool(dir, bin string, args ...string) *exec.Cmd {
	c := exec.Command(bin, args...)
	c.Dir = dir
	c.Env = []string{"GOWORK=off", "GOPROXY=off", "GONOPROXY=none", "GOVCS=*:off", "GOTOOLCHAIN=local", "GOENV=off", "GIT_CONFIG_NOSYSTEM=1", "GIT_CONFIG_GLOBAL=" + os.DevNull}
	for _, key := range strings.Fields("PATH HOME USER TMPDIR TEMP TMP GOPATH GOMODCACHE GOCACHE GOROOT GOMAXPROCS SYSTEMROOT") {
		if v := os.Getenv(key); v != "" {
			c.Env = append(c.Env, key+"="+v)
		}
	}
	return c
}

func (p Project) snapshot(dest string) (Manifest, []byte, error) {
	var m Manifest
	git := func(args ...string) (string, error) {
		b, err := tool(p.Root, "git", args...).Output()
		if err != nil {
			return "", errors.New("cannot establish Git source revision")
		}
		return strings.TrimSuffix(string(b), "\n"), nil
	}
	clean, err := git("status", "--porcelain", "--untracked-files=all", "--", ".")
	if err != nil || clean != "" {
		return m, nil, errors.New("clean, tracked release source required")
	}
	m.Commit, err = git("rev-parse", "--verify", "HEAD")
	if err != nil {
		return m, nil, err
	}
	m.RevisionTime, err = git("show", "-s", "--format=%cI", "HEAD")
	if err != nil {
		return m, nil, err
	}
	// Status alone ignores paths marked assume-unchanged or skip-worktree.
	// Check every byte we build against the actual committed blob.
	list, err := git("ls-tree", "-rz", m.Commit, "--", ".")
	if err != nil {
		return m, nil, err
	}
	files := map[string]string{}
	for _, entry := range strings.Split(strings.TrimSuffix(list, "\x00"), "\x00") {
		header, path, found := strings.Cut(entry, "\t")
		fields := strings.Fields(header)
		if !found || len(fields) != 3 || fields[1] != "blob" || fields[0] != "100644" && fields[0] != "100755" {
			return m, nil, errors.New("unsupported tracked source")
		}
		if !fs.ValidPath(path) || strings.ContainsAny(path, "\n\r\\") || strings.HasPrefix(filepath.Base(path), ".env") || strings.HasSuffix(path, ".key") {
			return m, nil, errors.New("unsupported or sensitive release path")
		}
		name := filepath.Join(p.Root, path)
		info, err := os.Lstat(name)
		if err != nil || !info.Mode().IsRegular() {
			return m, nil, errors.New("non-regular tracked source")
		}
		data, err := os.ReadFile(name)
		if err != nil {
			return m, nil, err
		}
		// Match Git's object format. Signed manifest digests always use SHA-256.
		blob := sha256.New()
		if len(fields[2]) == 40 {
			blob = sha1.New()
		}
		fmt.Fprintf(blob, "blob %d\x00", len(data))
		blob.Write(data)
		if fmt.Sprintf("%x", blob.Sum(nil)) != fields[2] || (info.Mode()&0100 != 0) != (fields[0] == "100755") {
			return m, nil, errors.New("tracked source differs from committed tree")
		}
		files[path] = hash(data)
		if dest != "" {
			to := filepath.Join(dest, path)
			if err = os.MkdirAll(filepath.Dir(to), 0700); err != nil {
				return m, nil, err
			}
			if err = os.WriteFile(to, data, info.Mode().Perm()&0700); err != nil {
				return m, nil, err
			}
		}
	}
	if files["kimepop.json"] == "" || files["go.mod"] == "" || files["main.go"] == "" {
		return m, nil, errors.New("expected tracked service sources")
	}
	source := formatted(files)
	m.Source = hash(source)
	m.Project = p.Name
	m.GeneratedBy = p.Generator
	return m, source, nil
}

func inventory(file string, m Manifest) ([]byte, error) {
	info, err := buildinfo.ReadFile(file)
	if err != nil {
		return nil, err
	}
	type obj = map[string]any
	components := []obj{}
	for _, dep := range info.Deps {
		if dep.Replace != nil {
			dep = dep.Replace
		}
		if dep.Version == "" {
			return nil, errors.New("unversioned build dependency")
		}
		components = append(components, obj{"type": "library", "name": dep.Path, "version": dep.Version})
	}
	return formatted(obj{"bomFormat": "CycloneDX", "specVersion": "1.6", "version": 1, "metadata": obj{"component": obj{"type": "application", "name": m.Project, "version": m.Version}}, "components": components}), nil
}

func message(raw []byte) []byte { return append([]byte("kimepop-evidence-v1\x00"), raw...) }
func publicKey() ed25519.PublicKey {
	b, err := base64.StdEncoding.DecodeString(os.Getenv("KIMEPOP_RELEASE_KEY"))
	if err != nil || len(b) != ed25519.PublicKeySize {
		return nil
	}
	return b
}

func (p Project) Build(version, dest string, dry bool, out io.Writer) error {
	if !semver.IsValid(version) || version != semver.Canonical(version) {
		return errors.New("expected canonical release version such as v1.2.0")
	}
	if _, err := os.Lstat(dest); !os.IsNotExist(err) {
		return errors.New("new release directory required")
	}
	dir, err := filepath.Abs(dest)
	if err != nil {
		return err
	}
	if rel, e := filepath.Rel(p.Root, dir); e != nil || filepath.IsLocal(rel) {
		return errors.New("publish outside service checkout")
	}
	if dry {
		if _, _, err = p.snapshot(""); err != nil {
			return err
		}
		fmt.Fprintln(out, "would verify and sign", p.Name, version)
		return nil
	}
	seed, err := base64.StdEncoding.DecodeString(os.Getenv("KIMEPOP_RELEASE_SIGNING_SEED"))
	if err != nil || len(seed) != ed25519.SeedSize {
		return errors.New("missing release signing seed")
	}
	private := ed25519.NewKeyFromSeed(seed)
	clear(seed)
	defer clear(private)
	if !bytes.Equal(private.Public().(ed25519.PublicKey), publicKey()) {
		return errors.New("signing key does not match trust configuration")
	}
	tmp, err := os.MkdirTemp(filepath.Dir(dir), ".release-*")
	if err != nil {
		return err
	}
	defer os.RemoveAll(tmp)
	stage := filepath.Join(tmp, "out")
	if err = os.Mkdir(stage, 0700); err != nil {
		return err
	}
	var m Manifest
	var sources []byte
	build := func(root, dest string) error {
		return tool(root, "go", "build", "-mod=readonly", "-trimpath", "-buildvcs=false", "-ldflags=-X=kimepop.local/"+p.Name+"/internal/core.releaseCommit="+m.Commit, "-o", dest, ".").Run()
	}
	binary := filepath.Join(stage, "api")
	for i := range 2 {
		root := filepath.Join(tmp, fmt.Sprint(i))
		snap, data, err := p.snapshot(root)
		if err != nil {
			return err
		}
		if i == 0 {
			m, sources = snap, data
			m.Version = version
			m.Target = runtime.GOOS + "/" + runtime.GOARCH
			m.Toolchain = runtime.Version()
			for _, args := range [][]string{{"mod", "verify"}, {"vet", "-mod=readonly", "./..."}, {"test", "-mod=readonly", "-race", "-count=1", "./..."}} {
				label := "go " + strings.Join(args, " ")
				if err = tool(root, "go", args...).Run(); err != nil {
					return fmt.Errorf("release check failed: %s", label)
				}
				m.Checks = append(m.Checks, label)
			}
			if build(root, binary) != nil {
				return errors.New("release compilation failed")
			}
			m.Binary, err = fingerprint(binary)
			if err != nil {
				return err
			}
		} else {
			if snap.Commit != m.Commit || m.Source != snap.Source {
				return errors.New("source revision changed during release")
			}
			second := filepath.Join(tmp, "repeat")
			if build(root, second) != nil {
				return errors.New("repeat build failed")
			}
			digest, err := fingerprint(second)
			if err != nil || m.Binary != digest {
				return errors.New("non-reproducible binary")
			}
			m.Checks = append(m.Checks, "two matching go builds")
		}
	}
	sbom, err := inventory(binary, m)
	if err != nil {
		return err
	}
	m.Inventory = hash(sbom)
	raw := formatted(m)
	signature := ed25519.Sign(private, message(raw))
	for name, data := range map[string][]byte{"sources.json": sources, "sbom.cdx.json": sbom, "release.json": raw, "signature": signature} {
		if err = os.WriteFile(filepath.Join(stage, name), data, 0600); err != nil {
			return err
		}
	}
	if _, err = p.Verify(stage); err != nil {
		return err
	}
	if err = os.Rename(stage, dir); err != nil {
		return err
	}
	fmt.Fprintln(out, "signed", version, m.Commit, m.Binary)
	return nil
}

func (p Project) Verify(dir string) (Manifest, error) {
	var m Manifest
	invalid := errors.New("release verification failed")
	raw, err := os.ReadFile(filepath.Join(dir, "release.json"))
	if err != nil {
		return m, invalid
	}
	signature, err := os.ReadFile(filepath.Join(dir, "signature"))
	key := publicKey()
	if err != nil || key == nil || !ed25519.Verify(key, message(raw), signature) || json.Unmarshal(raw, &m) != nil || m.Project != p.Name || semver.Canonical(m.Version) != m.Version || m.Version == "" {
		return m, invalid
	}
	if _, err = time.Parse(time.RFC3339, m.RevisionTime); err != nil {
		return m, invalid
	}
	for name, want := range map[string]string{"api": m.Binary, "sources.json": m.Source, "sbom.cdx.json": m.Inventory} {
		if got, err := fingerprint(filepath.Join(dir, name)); err != nil || got != want {
			return m, invalid
		}
	}
	snap, _, err := p.snapshot("")
	if err != nil || snap.Commit != m.Commit || snap.Source != m.Source {
		return m, errors.New("release does not match checkout")
	}
	return m, nil
}
