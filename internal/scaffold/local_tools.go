package scaffold

import (
	"archive/zip"
	"bytes"
	"crypto/sha256"
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
)

// Only run explicit commands in a loaded project. No command text is
// interpolated into a shell. Dry runs never invoke the toolchain.
func (p project) local(cmd string, o options, out io.Writer) error {
	if err := p.resolve(); err != nil {
		return err
	}
	if cmd == "docs" {
		contract, markdown := p.docs()
		return (plan{"docs/API.md": file{data: markdown}, "internal/modules/openapi.json": file{data: contract}, "docs/_generated/KIMEPOP.md": file{data: asset("docs/GO.md")}, "docs/_generated/GUI.md": file{data: asset("docs/GUI.md")}}).apply(p.root, "docs", o, out)
	}
	run := func(args ...string) error {
		if o.dry {
			fmt.Fprintln(out, "go", strings.Join(args, " "))
			return nil
		}
		c := exec.Command("go", args...)
		c.Dir = p.root
		c.Stdout = out
		c.Stderr = out
		if cmd == "seed" {
			c.Stdin = os.Stdin
		}
		return c.Run()
	}
	switch cmd {
	case "test":
		return run("test", "-count=1", "./...")
	case "benchmark":
		return run("test", "-run", "^$", "-bench", ".", "-benchmem", "./...")
	case "verify":
		if !o.dry {
			if err := execute("doctor", nil, options{}, out); err != nil {
				return err
			}
		}
		for _, args := range [][]string{{"mod", "verify"}, {"vet", "./..."}, {"test", "-race", "-count=1", "./..."}, {"build", "./..."}} {
			if err := run(args...); err != nil {
				return err
			}
		}
		return nil
	case "serve", "dev":
		if o.dry {
			return run("build", ".")
		}
		return p.serve(cmd == "dev", out)
	case "seed":
		if !p.iam || p.Enterprise {
			return fmt.Errorf("seed requires local IAM")
		}
		return run("run", ".", "seed-iam")
	case "build", "package":
		if !pathRE.MatchString(p.Name) {
			return fmt.Errorf("invalid project name")
		}
		name := p.Name
		if runtime.GOOS == "windows" {
			name += ".exe"
		}
		if o.dry {
			return run("build", "-trimpath", "-buildvcs=false", "-o", filepath.Join("bin", name), ".")
		}
		tmp, err := os.MkdirTemp("", "kimepop-build-*")
		if err != nil {
			return err
		}
		defer os.RemoveAll(tmp)
		binary := filepath.Join(tmp, name)
		if err := run("build", "-trimpath", "-buildvcs=false", "-o", binary, "."); err != nil {
			return err
		}
		data, err := os.ReadFile(binary)
		if err != nil {
			return err
		}
		mode := os.FileMode(0755)
		if cmd == "package" {
			data, err = packageBinary(name, data)
			if err != nil {
				return err
			}
			name = p.Name + ".zip"
			mode = 0644
		}
		root, err := os.OpenRoot(p.root)
		if err != nil {
			return err
		}
		defer root.Close()
		if err := root.Mkdir("bin", 0755); err != nil && !os.IsExist(err) {
			return err
		}
		if info, err := root.Lstat("bin"); err != nil || !info.IsDir() {
			return fmt.Errorf("unsafe bin directory")
		}
		dest := filepath.Join("bin", name)
		if info, err := root.Lstat(dest); err == nil && !info.Mode().IsRegular() || err != nil && !os.IsNotExist(err) {
			return fmt.Errorf("unsafe build destination")
		}
		if err := replaceSource(root, dest, mode, data); err != nil {
			return err
		}
		fmt.Fprintf(out, "%x  %s\n", sha256.Sum256(data), dest)
		return nil
	}
	return fmt.Errorf("unsupported project operation")
}

func packageBinary(name string, data []byte) ([]byte, error) {
	var result bytes.Buffer
	archive := zip.NewWriter(&result)
	header := zip.FileHeader{Name: name, Method: zip.Deflate}
	header.SetMode(0755)
	binary, err := archive.CreateHeader(&header)
	if err != nil {
		return nil, err
	}
	if _, err = binary.Write(data); err != nil {
		return nil, err
	}
	manifest, err := archive.Create("SHA256SUMS")
	if err != nil {
		return nil, err
	}
	if _, err = fmt.Fprintf(manifest, "%x  %s\n", sha256.Sum256(data), name); err != nil {
		return nil, err
	}
	if err = archive.Close(); err != nil {
		return nil, err
	}
	return result.Bytes(), nil
}
