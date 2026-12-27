package gui

import (
	"archive/zip"
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/json"
	"io"
	"io/fs"
	"maps"
	"os"
	"path/filepath"
	"runtime"
	"runtime/debug"
	"slices"
	"strings"
	"sync"
	"time"
)

type archiveOwner struct {
	data   []byte
	charge int64
	grants []string
}

type ownerKey [sha256.Size]byte

type ownerCache struct {
	entries map[ownerKey]archiveOwner
	order   []ownerKey
	bytes   int64
}

// This cache is scoped to one listener and stores only fresh output from
// the embedded Go templates. External Node programs can change independently.
func (c *ownerCache) put(key ownerKey, owner archiveOwner, limit int64) {
	if c.entries == nil {
		c.entries = map[ownerKey]archiveOwner{}
	}
	if _, exists := c.entries[key]; exists || int64(len(owner.data)) > limit {
		return
	}
	c.bytes += int64(len(owner.data))
	for c.bytes > limit && len(c.order) > 0 {
		stale := c.order[0]
		c.order = c.order[1:]
		c.bytes -= int64(len(c.entries[stale].data))
		delete(c.entries, stale)
	}
	c.entries[key] = owner
	c.order = append(c.order, key)
}

func ownerVersion(service design, prefix string, collect bool, grants []string) (ownerKey, error) {
	// Cross-service contracts and project identity are rendered separately.
	service.Architecture = nil
	body, err := json.Marshal([]any{service, prefix, collect, grants})
	return sha256.Sum256(body), err
}

var generationTime = time.Date(2000, 1, 1, 0, 0, 0, 0, time.UTC)

func zipHeader(name string, mode fs.FileMode) *zip.FileHeader {
	h := &zip.FileHeader{Name: name, Method: zip.Deflate, Modified: generationTime}
	h.SetMode(mode)
	return h
}

func archiveName(name string) bool {
	return fs.ValidPath(name) && name != "." && !strings.ContainsAny(name, "\\:\x00")
}

func packageOwner(ctx context.Context, dir, prefix string) (archiveOwner, error) {
	var buf bytes.Buffer
	w := zip.NewWriter(&buf)
	source := os.DirFS(dir)
	var used int64
	err := fs.WalkDir(source, ".", func(name string, entry fs.DirEntry, err error) error {
		if err != nil {
			return err
		}
		if err := ctx.Err(); err != nil {
			return err
		}
		if entry.IsDir() {
			return nil
		}
		if !entry.Type().IsRegular() || !archiveName(name) {
			return generationHint("Only regular project files can be archived.")
		}
		info, err := entry.Info()
		if err != nil {
			return err
		}
		if err := chargeSource(&used, prefix+name, info.Size()); err != nil {
			return err
		}
		file, err := source.Open(name)
		if err != nil {
			return err
		}
		defer file.Close()
		target, err := w.CreateHeader(zipHeader(prefix+name, info.Mode()))
		if err != nil {
			return err
		}
		n, err := io.Copy(target, io.LimitReader(file, info.Size()+1))
		if err != nil {
			return err
		}
		if n != info.Size() {
			return generationHint("Source changed during generation.")
		}
		return nil
	})
	if err != nil {
		return archiveOwner{}, err
	}
	if err := w.Close(); err != nil {
		return archiveOwner{}, err
	}
	return archiveOwner{data: buf.Bytes(), charge: used}, nil
}

func mergeOwners(ctx context.Context, owners []archiveOwner, root string, extra map[string][]byte, available int64) ([]byte, error) {
	var data bytes.Buffer
	w := zip.NewWriter(&data)
	seen := map[string]bool{}
	reserve := func(name string) error {
		if err := ctx.Err(); err != nil {
			return err
		}
		key := strings.ToLower(name)
		if seen[key] || !archiveName(name) {
			return generationHint("Invalid or conflicting project file path.")
		}
		seen[key] = true
		return nil
	}
	for _, owner := range owners {
		r, err := zip.NewReader(bytes.NewReader(owner.data), int64(len(owner.data)))
		if err != nil {
			return nil, err
		}
		for _, file := range r.File {
			if err := reserve(file.Name); err != nil {
				return nil, err
			}
			if err := w.Copy(file); err != nil {
				return nil, err
			}
		}
	}
	var metadata int64
	for _, rel := range slices.Sorted(maps.Keys(extra)) {
		name := root + "/" + rel
		if err := reserve(name); err != nil {
			return nil, err
		}
		body := extra[rel]
		if err := chargeSource(&metadata, name, int64(len(body))); err != nil {
			return nil, err
		}
		if metadata > available {
			return nil, spaceError
		}
		f, err := w.CreateHeader(zipHeader(name, 0600))
		if err != nil {
			return nil, err
		}
		if _, err = f.Write(body); err != nil {
			return nil, err
		}
	}
	if err := w.Close(); err != nil {
		return nil, err
	}
	return data.Bytes(), nil
}

const spaceError = generationHint("The generated source needs more memory or temporary space. Free space and try again.")

func generate(ctx context.Context, d design, cache *ownerCache, report func(generationProgress)) ([]byte, error) {
	services, err := d.services()
	if err != nil {
		return nil, err
	}
	progress := generationProgress{Stage: "generating", Total: len(services)}
	report(progress)
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	tmp, err := os.MkdirTemp("", "kimepop-")
	if err != nil {
		return nil, generationHint("Cannot create temporary project directory.")
	}
	defer os.RemoveAll(tmp)
	binary, err := os.Executable()
	if err != nil {
		return nil, generationHint("Cannot locate kimepop-go.")
	}
	// Bound both scratch allocations and encoded data, including metadata.
	limit := min(int64(1<<30), temporaryBudget(tmp), debug.SetMemoryLimit(-1)/3)
	if int64(len(services))*(1<<20)+int64(len(d.Modules))*32768 > limit {
		return nil, spaceError
	}
	workers := max(1, min(3, runtime.GOMAXPROCS(0), int(limit/(256<<20))))
	overlay, err := d.projectFiles(services)
	if err != nil {
		return nil, err
	}
	catalog := d.IAM == "standalone" || d.IAM == "embedded" && len(services) > 1
	owners := make([]archiveOwner, len(services))
	grants := map[string]bool{}
	var available = limit
	var guard sync.Mutex
	worker := func(ctx context.Context, i int, names []string) error {
		service := services[i]
		prefix := d.Name + "/"
		if len(services) > 1 {
			prefix += "services/" + service.Name + "/"
		}
		key, err := ownerVersion(service, prefix, catalog, names)
		if err != nil {
			return err
		}
		guard.Lock()
		owner, reused := cache.entries[key]
		guard.Unlock()
		if !reused {
			serviceGrants, err := service.buildOwner(ctx, tmp, binary, catalog, names)
			if err != nil {
				return err
			}
			root := filepath.Join(tmp, service.Name)
			owner, err = packageOwner(ctx, root, prefix)
			if err != nil {
				return err
			}
			if err := os.RemoveAll(root); err != nil {
				return err
			}
			owner.grants = serviceGrants
		}
		guard.Lock()
		defer guard.Unlock()
		if err := ctx.Err(); err != nil {
			return err
		}
		available -= owner.charge
		if available < 0 {
			return spaceError
		}
		if reused {
			progress.Reused++
		} else if service.Runtime == "go" {
			cache.put(key, owner, min(192<<20, limit/3))
		}
		owners[i] = owner
		for _, name := range owner.grants {
			grants[name] = true
		}
		progress.Completed++
		progress.Service = service.Name
		report(progress)
		return nil
	}
	// Every owner is isolated. IAM is the only generated service whose code
	// also depends on the other owners' permission catalogues.
	work, cancel := context.WithCancelCause(ctx)
	defer cancel(nil)
	var wg sync.WaitGroup
	queue := make(chan int)
	for range workers {
		wg.Go(func() {
			for i := range queue {
				if work.Err() != nil {
					return
				}
				if err := worker(work, i, nil); err != nil {
					cancel(err)
					return
				}
			}
		})
	}
	issuer := -1
dispatch:
	for i, s := range services {
		if s.IAM == "embedded" {
			issuer = i
			continue
		}
		select {
		case queue <- i:
		case <-work.Done():
			break dispatch
		}
	}
	close(queue)
	wg.Wait()
	if err := context.Cause(work); err != nil {
		return nil, err
	}
	if issuer >= 0 {
		if err := worker(work, issuer, slices.Sorted(maps.Keys(grants))); err != nil {
			return nil, err
		}
	}
	progress.Stage, progress.Service = "packaging", ""
	report(progress)
	data, err := mergeOwners(ctx, owners, d.Name, overlay, available)
	if err != nil {
		return nil, err
	}
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	progress.Stage = "ready"
	report(progress)
	return data, nil
}
