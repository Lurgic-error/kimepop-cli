package scaffold

import (
	"bytes"
	"crypto/sha256"
	"fmt"
	"go/format"
	"os"
	"path/filepath"
	"slices"
	"strings"

	"golang.org/x/mod/modfile"
	"golang.org/x/mod/semver"
)

// Select from the same trusted module files as the CLI. No go executable,
// module cache or network access is needed on the user's machine.
func runtimeManifest(database string, data, sum []byte) ([]byte, []byte, error) {
	include := func(key string) bool {
		profiles, restricted := runtimeProfiles[key]
		// The optional adapters package ships the implementations and test
		// suites for every driver. Entries with no profiles belong to CLI
		// tooling and must still stay out of the generated module.
		if database == "adapters" {
			return !restricted || len(profiles) != 0
		}
		return !restricted || slices.Contains(profiles, database)
	}
	mod, err := modfile.Parse("go.mod", data, nil)
	if err != nil {
		return nil, nil, err
	}
	for _, r := range mod.Require {
		if !include(r.Mod.Path) {
			if err := mod.DropRequire(r.Mod.Path); err != nil {
				return nil, nil, err
			}
		}
	}
	mod.Cleanup()
	manifest, err := mod.Format()
	if err != nil {
		return nil, nil, err
	}
	var checksums bytes.Buffer
	for line := range strings.Lines(string(sum)) {
		fields := strings.Fields(line)
		if len(fields) != 3 {
			return nil, nil, fmt.Errorf("invalid embedded go.sum entry")
		}
		if include(fields[0] + " " + fields[1]) {
			checksums.WriteString(line)
		}
	}
	return manifest, checksums.Bytes(), nil
}

// Only replace exact starter versions, after removing the project's import path.
// SQL services with collector trust, across the supported discovery and
// shutdown combinations. V16 predates collector trust but includes both
// private provider trust and explicit shutdown failure status.
const (
	// Last stock SQL entry point before the service link shutdown hook.
	starterV22 = "a17b5c35b7c2fe9aab82761dc50e57f6e0d483dd0b81cdfa83f0bc71f952da39"
	starterV21 = "87170319cb1b1481f320364c7699cdd7ff2347d13e1d41bc2590803ecf9a3e7b"
	starterV20 = "b10a40305ea5506bc52c50e37100ded61d3ee27267aa36d61ae80a0e552e46d1"
	starterV19 = "31a67e7277cf5d30ee53294b9a55cb5f1344d617c536d7afad71a71825f2fad0"
	starterV18 = "60c8e62bff57693e8e1679b9e2477373e08175406c562335d889bc23cbe79703"
	starterV17 = "2247e1d2e11252a66dd7d265c12a687389b6aef3bfc07f6aad2644785a8aee6e"
	starterV16 = "9d8dfdd2bde72534830cc54eb225b799019105426d3593c29d6f5628909d276e"
)

// SQL starters with explicit shutdown failure status, before discovery
// binding and before private CA transport support, respectively.
const starterV15 = "f2c6730bd03754974663e1c82293642a368b2ddf72a76658fc142d38dc01842f"
const starterV14 = "a44900f3586604b7bdd3883811d8826f9fc7d5924ac2d1414f54d15b1c51635b"
const starterV13 = "3da1f9013098d010893e122a7e6a0cdc3b945b3f5f998642950e9ba9bd313519"
const starterV12 = "d89cac6d8424f73ae3ac086e4c6abf264b96c3df14654b9347c8831b37131407"
const starterV11 = "0437ff85a08207a50be5db464fd6bbeb922efa8d0a5363c713d84106b973f339"
const starterV10 = "3824ba9dfc408e3ae47639054d18559178f79cf59f8b6134097922bbb2121931"
const starterV9 = "56cef3e4865ce60ced1e21b911b794e0ee398425a2360b3e4c5a795dc4a2be08"
const starterV8 = "f0ef350c2f57467945c47ec5a0ff08f33c9af83250f4f0ef3b94b4c1d5de47ec"
const starterV7 = "5913d244272b89493c584163575d0ffa81f0c2fd5704fdc132edd82ae4f6c2c8"
const starterV6 = "bd8b9a0280f9be43833fe56cf7ffe321edfde348f1fbcfa1848af5528ea3d8b7"
const starterV5 = "d8d73fae4164f77a4f4f9a065305c6eb1dafa1b8bd89376cb1b24643e4ccd79d"
const starterV4 = "5b1245578ca072bf7857605a81be4c37b0eeaac7112d84a726605e6c9de4d94c"
const starterV3 = "7769cf8f627b55809c8a9ac8bd3283b527f4871e202ff8d42629855579cf82a3"
const starterV2 = "fd189e38db6e6ee061ddf31ac721f806f7ab2fa6d96159920f077b6ba84aac5c"
const starterV1 = "c84f23356cf9d393ac7bdc64c378bbbddaec0f7143673d30b619de693ebd9f7f"

// Compare historical combinations only at the original generated anchors.
// No normalized source is written to the user's project.
func beforeLinkDrain(data []byte) []byte {
	const handler = "\thandler := core.Handler(db, modules.All, auth, modules.OpenAPI)\n"
	const capture = "\tstopLinks := core.LinkShutdown(handler)\n"
	const stop = `		if err := stopLinks(timeout); err != nil {
			slog.Error("Integration shutdown", "error", err)
			os.Exit(1)
		}
`
	const done = "\t\tclose(done)\n"
	if !bytes.Contains(data, []byte(handler+capture)) || !bytes.Contains(data, []byte(stop+done)) {
		return data
	}
	prior := bytes.Replace(data, []byte(handler+capture), []byte(handler), 1)
	return bytes.Replace(prior, []byte(stop+done), []byte(done), 1)
}

func (p project) upgrade(files plan, module string) error {
	read := func(name string) ([]byte, error) { return os.ReadFile(filepath.Join(p.root, name)) }
	if data, err := read("main.go"); err == nil {
		comparison := beforeLinkDrain(data)
		// Document starters include the service name outside their import paths.
		// IAM startup and the schema check shipped independently. Accept only
		// byte-for-byte matches of those generated combinations.
		if documentDriver(p.Database) != "" {
			current := files["main.go"].data
			old := bytes.Replace(current, []byte("if modules.Enterprise || env("), []byte("if modules.Enterprise || seed || env("), 1)
			preGuard := func(starter []byte) []byte {
				return bytes.Replace(starter, []byte(" if err==nil {err=adapters.CheckSchema(startup,db,modules.All)}\n"), nil, 1)
			}
			candidates := [][]byte{old, preGuard(old), preGuard(current)}
			// Compare whole generated document starters from before the
			// external-profile guard, without rewriting authored source.
			for _, starter := range append([][]byte{current}, candidates...) {
				start := bytes.Index(starter, []byte("_, policyErr := core.LoadDiscoveryPolicy("))
				end := bytes.Index(starter, []byte("auth := core.Auth{"))
				if start >= 0 && end > start {
					candidates = append(candidates, bytes.Replace(starter, starter[start:end], nil, 1))
				}
			}
			// Older starters logged a drain timeout but exited successfully.
			// Require a whole-file match, including prior IAM and schema guards.
			const shutdownLog = `slog.Error("Shutdown", "error", err)`
			for _, starter := range append([][]byte{current}, candidates...) {
				candidates = append(candidates, bytes.Replace(starter, []byte(shutdownLog+"\n\t\t\tos.Exit(1)"), []byte(shutdownLog), 1))
			}
			for _, candidate := range append(candidates, current) {
				if formatted, e := format.Source(candidate); e == nil && bytes.Equal(beforeLinkDrain(formatted), comparison) {
					files["main.go"] = file{current, false}
					break
				}
			}
		}
		// The 22 historical starter digests use this fixed identifier. It is never fetched.
		const starterIdentity = "github.com/Lurgic-error/kimepop"
		base := bytes.ReplaceAll(comparison, []byte(module), []byte(starterIdentity))
		switch fmt.Sprintf("%x", sha256.Sum256(base)) {
		case starterV1, starterV2, starterV3, starterV4, starterV5, starterV6, starterV7,
			starterV8, starterV9, starterV10, starterV11, starterV12, starterV13, starterV14,
			starterV15, starterV16, starterV17, starterV18, starterV19, starterV20, starterV21, starterV22:
			files["main.go"] = file{files["main.go"].data, false}
		}
	}
	return p.mergeManifest(files, module, false)
}

func (p project) mergeManifest(files plan, module string, adapters bool) error {
	read := func(name string) ([]byte, error) { return os.ReadFile(filepath.Join(p.root, name)) }
	old, err := read("go.mod")
	if os.IsNotExist(err) && !adapters {
		return nil
	}
	if err != nil {
		return err
	}
	mod, err := modfile.Parse("go.mod", old, nil)
	if err != nil {
		return err
	}
	template, err := modfile.Parse("go.mod", files["go.mod"].data, nil)
	if err != nil {
		return err
	}
	if mod.Module == nil || mod.Module.Mod.Path != module {
		return fmt.Errorf("expected project module %s", module)
	}
	// When extending a pristine starter use the trusted, ordered manifests
	// directly. A customized module or checksum file is merged independently.
	var originalMod, originalSum []byte
	if adapters {
		originalMod, originalSum, err = runtimeManifest(p.Database, bytes.Replace(asset("go.mod"), []byte(source), []byte(module), 1), asset("go.sum"))
		if err != nil {
			return err
		}
	}
	versions := map[string]string{}
	for _, r := range mod.Require {
		versions[r.Mod.Path] = r.Mod.Version
	}
	changed := false
	for _, r := range template.Require {
		if adapters {
			if _, driver := runtimeProfiles[r.Mod.Path]; !driver {
				continue // Don't upgrade unrelated runtime libraries on install.
			}
		}
		if v := versions[r.Mod.Path]; v != "" && semver.Compare(v, r.Mod.Version) >= 0 {
			continue
		}
		changed = true
		if versions[r.Mod.Path] == "" {
			mod.AddNewRequire(r.Mod.Path, r.Mod.Version, r.Indirect)
			continue
		}
		if err := mod.AddRequire(r.Mod.Path, r.Mod.Version); err != nil {
			return err
		}
	}
	switch {
	case adapters && !changed:
		files["go.mod"] = fileData(old)
	case !adapters || !bytes.Equal(old, originalMod):
		mod.Cleanup()
		mod.SortBlocks()
		data, err := mod.Format()
		if err != nil {
			return err
		}
		files["go.mod"] = file{data, false}
	}
	oldSum, err := read("go.sum")
	if err != nil && !os.IsNotExist(err) {
		return err
	}
	merged, err := mergeChecksums(oldSum, files["go.sum"].data)
	if err != nil {
		return err
	}
	if !adapters || !bytes.Equal(oldSum, originalSum) {
		files["go.sum"] = file{merged, false}
	}
	return nil
}

// Preserve the project's ordering and spacing, including when no upgrade is
// needed. A conflicting digest requires review even with --allow-dirty.
func mergeChecksums(current, required []byte) ([]byte, error) {
	type key struct{ path, version, algorithm string }
	seen := map[key]string{}
	out := bytes.NewBuffer(bytes.Clone(current))
	// Validate against the full root manifest too. A developer may still
	// import an unselected adapter, but only required entries are appended.
	for source, data := range [][]byte{current, required, asset("go.sum")} {
		for line := range strings.Lines(string(data)) {
			fields := strings.Fields(line)
			if len(fields) == 0 {
				continue
			}
			if len(fields) != 3 {
				return nil, fmt.Errorf("invalid go.sum entry")
			}
			algorithm, digest, ok := strings.Cut(fields[2], ":")
			if !ok || algorithm == "" || digest == "" {
				return nil, fmt.Errorf("invalid go.sum checksum for %s %s", fields[0], fields[1])
			}
			k := key{fields[0], fields[1], algorithm}
			if old, ok := seen[k]; ok {
				if old != digest {
					return nil, fmt.Errorf("conflicting go.sum checksums for %s %s", k.path, k.version)
				}
				continue
			}
			seen[k] = digest
			if source == 1 {
				if out.Len() > 0 && out.Bytes()[out.Len()-1] != '\n' {
					out.WriteByte('\n')
				}
				out.WriteString(line)
			}
		}
	}
	return out.Bytes(), nil
}
