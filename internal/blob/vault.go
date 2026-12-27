// Package blob supplies an optional encrypted, single-writer staging area.
// Store its key independently of the private storage directory.
package blob

import (
	"bytes"
	"context"
	"crypto/aes"
	"crypto/cipher"
	"crypto/rand"
	"crypto/sha256"
	"encoding/binary"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"net/http"
	"os"
	"strings"
	"sync"
	"time"
)

type Scope struct{ Tenant, Module, Record, Actor, Purpose string }
type Config struct {
	Finalize      func(context.Context, Scope, Upload, string) bool
	Directory     string
	EncryptionKey []byte
	MaxBytes      int64
	Clock         func() time.Time
	// Recheck current actor, purpose, tenant, record and lifecycle for every
	// operation. Publish requires a committed attachment, prune a confirmed orphan.
	Allow func(context.Context, Scope, string) bool
	Scan  func(context.Context, io.Reader) error
}
type Upload struct {
	ID, Type, State, Digest string
	Size, Offset            int64
	Updated                 time.Time
}
type metadata struct {
	Upload
	Scope  Scope
	Length int64
}
type Vault struct {
	writer *os.File
	busy   map[string]bool
	root   *os.Root
	cfg    Config
	aead   cipher.AEAD
	mu     sync.Mutex
}

var errBlob = errors.New("attachment unavailable or operation denied")

const block = 64 << 10

func Open(c Config) (*Vault, error) {
	info, err := os.Lstat(c.Directory)
	if err != nil || !info.IsDir() || info.Mode().Perm()&0077 != 0 || len(c.EncryptionKey) != 32 || c.MaxBytes <= 0 || c.MaxBytes > 1<<40 || c.Allow == nil || c.Scan == nil || c.Finalize == nil {
		return nil, errBlob
	}
	if c.Clock == nil {
		c.Clock = time.Now
	}
	key, err := aes.NewCipher(c.EncryptionKey)
	if err != nil {
		return nil, err
	}
	c.EncryptionKey = nil
	aead, err := cipher.NewGCMWithRandomNonce(key)
	if err != nil {
		return nil, err
	}
	root, err := os.OpenRoot(c.Directory)
	if err != nil {
		return nil, err
	}
	writer, err := root.OpenFile(".writer", os.O_CREATE|os.O_RDWR, 0600)
	if err != nil || lock(writer) != nil {
		if writer != nil {
			writer.Close()
		}
		root.Close()
		return nil, errBlob
	}
	return &Vault{writer: writer, busy: map[string]bool{}, root: root, aead: aead, cfg: c}, nil
}
func (v *Vault) Close() error {
	v.mu.Lock()
	defer v.mu.Unlock()
	if len(v.busy) > 0 {
		return errBlob
	}
	return errors.Join(v.root.Close(), v.writer.Close())
}
func (s Scope) valid() bool {
	for _, val := range []string{s.Tenant, s.Module, s.Record, s.Actor, s.Purpose} {
		if strings.TrimSpace(val) == "" || len(val) > 256 {
			return false
		}
	}
	return true
}
func (v *Vault) allow(ctx context.Context, s Scope, op string) bool {
	return ctx.Err() == nil && s.valid() && v.cfg.Allow(ctx, s, op)
}
func (v *Vault) save(m *metadata) error {
	m.Updated = v.cfg.Clock().UTC()
	raw, err := json.Marshal(m)
	if err != nil {
		return err
	}
	name := m.ID + "." + rand.Text() + ".tmp"
	f, err := v.root.OpenFile(name, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0600)
	if err != nil {
		return err
	}
	defer v.root.Remove(name)
	_, err = f.Write(v.aead.Seal(nil, nil, raw, []byte("meta:"+m.ID)))
	if err == nil {
		err = f.Sync()
	}
	closeErr := f.Close()
	if err != nil {
		return err
	}
	if closeErr != nil {
		return closeErr
	}
	return v.root.Rename(name, m.ID+".meta")
}
func (v *Vault) load(s Scope, id string) (metadata, error) {
	var m metadata
	if len(id) != 32 {
		return m, errBlob
	}
	if _, err := hex.DecodeString(id); err != nil {
		return m, errBlob
	}
	raw, err := v.root.ReadFile(id + ".meta")
	if err != nil || len(raw) > 32768 {
		return m, errBlob
	}
	data, err := v.aead.Open(nil, nil, raw, []byte("meta:"+id))
	if err != nil || json.Unmarshal(data, &m) != nil || m.ID != id || m.Scope.Tenant != s.Tenant || m.Scope.Record != s.Record || m.Scope.Module != s.Module || m.Scope.Purpose != s.Purpose {
		return metadata{}, errBlob
	}
	return m, nil
}
func (v *Vault) Begin(ctx context.Context, s Scope, size int64, typ string) (Upload, error) {
	if !v.allow(ctx, s, "begin") || size <= 0 || size > v.cfg.MaxBytes {
		return Upload{}, errBlob
	}
	switch typ {
	case "text/plain", "application/pdf", "image/png", "image/jpeg":
	default:
		return Upload{}, errBlob
	}
	var b [16]byte
	rand.Read(b[:])
	id := hex.EncodeToString(b[:])
	v.mu.Lock()
	defer v.mu.Unlock()
	m := metadata{Upload: Upload{ID: id, Type: typ, Size: size, State: "uploading"}, Scope: s}
	if err := v.save(&m); err != nil {
		return Upload{}, err
	}
	return m.Upload, nil
}
func (v *Vault) Progress(ctx context.Context, s Scope, id string) (Upload, error) {
	if !v.allow(ctx, s, "progress") {
		return Upload{}, errBlob
	}
	v.mu.Lock()
	defer v.mu.Unlock()
	m, err := v.load(s, id)
	if err != nil || m.Scope.Actor != s.Actor {
		return Upload{}, errBlob
	}
	return m.Upload, nil
}
func aad(id string, offset int64) []byte { return []byte(fmt.Sprintf("chunk:%s:%d", id, offset)) }
func (v *Vault) Append(ctx context.Context, s Scope, id string, offset int64, r io.Reader, n int64) (Upload, error) {
	if !v.allow(ctx, s, "append") || n <= 0 || r == nil {
		return Upload{}, errBlob
	}
	v.mu.Lock()
	defer v.mu.Unlock()
	m, err := v.load(s, id)
	if err != nil || m.Scope.Actor != s.Actor || v.busy[id] || m.State != "uploading" || m.Offset != offset || n > m.Size-offset {
		return Upload{}, errBlob
	}
	v.busy[id] = true
	v.mu.Unlock()
	defer func() { v.mu.Lock(); delete(v.busy, id) }()
	flags := os.O_WRONLY
	if m.Length == 0 {
		flags |= os.O_CREATE
	}
	file, err := v.root.OpenFile(id+".data", flags, 0600)
	if err != nil {
		return Upload{}, err
	}
	defer file.Close()
	// Discard uncommitted trailing frames after an interrupted write.
	stat, err := file.Stat()
	if err != nil || stat.Size() < m.Length || file.Truncate(m.Length) != nil {
		return Upload{}, errBlob
	}
	if _, err = file.Seek(m.Length, io.SeekStart); err != nil {
		return Upload{}, err
	}
	var length [4]byte
	buf := make([]byte, block)
	for n > 0 {
		if ctx.Err() != nil {
			return Upload{}, ctx.Err()
		}
		chunk := buf[:min(n, block)]
		if _, err = io.ReadFull(r, chunk); err != nil {
			return Upload{}, err
		}
		encrypted := v.aead.Seal(nil, nil, chunk, aad(id, m.Offset))
		binary.BigEndian.PutUint32(length[:], uint32(len(encrypted)))
		if _, err = file.Write(length[:]); err != nil {
			return Upload{}, err
		}
		if _, err = file.Write(encrypted); err != nil {
			return Upload{}, err
		}
		m.Length += 4 + int64(len(encrypted))
		m.Offset += int64(len(chunk))
		n -= int64(len(chunk))
	}
	if err = file.Sync(); err != nil {
		return Upload{}, err
	}
	if err = v.save(&m); err != nil {
		return Upload{}, err
	}
	return m.Upload, nil
}

type frames struct {
	reader  io.Reader
	v       *Vault
	m       metadata
	offset  int64
	pending []byte
	ctx     context.Context
}

func (f *frames) Read(p []byte) (int, error) {
	if err := f.ctx.Err(); err != nil {
		return 0, err
	}
	if len(f.pending) == 0 {
		if f.offset == f.m.Size {
			return 0, io.EOF
		}
		var raw [4]byte
		if _, err := io.ReadFull(f.reader, raw[:]); err != nil {
			return 0, errBlob
		}
		n := binary.BigEndian.Uint32(raw[:])
		if n > uint32(block+f.v.aead.Overhead()) || n <= uint32(f.v.aead.Overhead()) {
			return 0, errBlob
		}
		data := make([]byte, n)
		if _, err := io.ReadFull(f.reader, data); err != nil {
			return 0, errBlob
		}
		plain, err := f.v.aead.Open(nil, nil, data, aad(f.m.ID, f.offset))
		if err != nil || int64(len(plain)) > f.m.Size-f.offset {
			return 0, errBlob
		}
		f.pending = plain
		f.offset += int64(len(plain))
	}
	n := copy(p, f.pending)
	f.pending = f.pending[n:]
	return n, nil
}
func (v *Vault) stream(ctx context.Context, m metadata, consume func(io.Reader) error) error {
	f, err := v.root.Open(m.ID + ".data")
	if err != nil {
		return errBlob
	}
	defer f.Close()
	stat, err := f.Stat()
	if err != nil || stat.Size() != m.Length {
		return errBlob
	}
	source := &frames{reader: f, v: v, m: m, ctx: ctx}
	if err = consume(source); err != nil || len(source.pending) > 0 || source.offset != m.Size {
		return errBlob
	}
	return nil
}

func (v *Vault) Finish(ctx context.Context, s Scope, id string) (Upload, error) {
	if !v.allow(ctx, s, "finish") {
		return Upload{}, errBlob
	}
	v.mu.Lock()
	defer v.mu.Unlock()
	m, err := v.load(s, id)
	if err != nil || m.Scope.Actor != s.Actor || v.busy[id] || m.Offset != m.Size || m.State != "uploading" {
		return Upload{}, errBlob
	}
	m.State = "quarantine"
	if err = v.save(&m); err != nil {
		return Upload{}, err
	}
	v.busy[id] = true
	defer delete(v.busy, id)
	hash := sha256.New()
	err = func() error {
		v.mu.Unlock()
		defer v.mu.Lock()
		if err := v.stream(ctx, m, func(r io.Reader) error { return inspectContent(m.Upload, r) }); err != nil {
			return err
		}
		return v.stream(ctx, m, func(r io.Reader) error {
			prefix := make([]byte, min(512, m.Size))
			if _, err := io.ReadFull(r, prefix); err != nil {
				return err
			}
			if strings.Split(http.DetectContentType(prefix), ";")[0] != m.Type {
				return errBlob
			}
			reader := io.MultiReader(bytes.NewReader(prefix), r)
			count := &io.LimitedReader{R: io.TeeReader(reader, hash), N: m.Size}
			if err := v.cfg.Scan(ctx, count); err != nil || count.N != 0 {
				return errBlob
			}
			return nil
		})
	}()
	if err != nil {
		return m.Upload, errBlob
	}
	m.Digest = hex.EncodeToString(hash.Sum(nil))
	entries, err := fs.ReadDir(v.root.FS(), ".")
	if err != nil {
		return m.Upload, err
	}
	m.State = "staged"
	for _, e := range entries {
		if !strings.HasSuffix(e.Name(), ".meta") {
			continue
		}
		other, err := v.load(s, strings.TrimSuffix(e.Name(), ".meta"))
		if err == nil && other.ID != id && other.Digest == m.Digest && (other.State == "published" || other.State == "staged") {
			m.State = "duplicate"
			break
		}
	}
	if err = v.save(&m); err != nil {
		return Upload{}, err
	}
	if m.State == "duplicate" {
		return m.Upload, errBlob
	}
	return m.Upload, nil
}
func (v *Vault) Publish(ctx context.Context, s Scope, id string) error {
	if !v.allow(ctx, s, "publish") {
		return errBlob
	}
	v.mu.Lock()
	defer v.mu.Unlock()
	m, err := v.load(s, id)
	if err != nil || m.State != "staged" && m.State != "published" {
		return errBlob
	}
	if !v.cfg.Finalize(ctx, s, m.Upload, "publish") {
		return errBlob
	}
	if m.State == "published" {
		return nil
	}
	m.State = "published"
	return v.save(&m)
}
func (v *Vault) Download(ctx context.Context, s Scope, id string, out io.Writer) error {
	if !v.allow(ctx, s, "download") || out == nil {
		return errBlob
	}
	v.mu.Lock()
	m, err := v.load(s, id)
	v.mu.Unlock()
	if err != nil || m.State != "published" || !v.cfg.Finalize(ctx, s, m.Upload, "download") {
		return errBlob
	}
	hash := sha256.New()
	if err = v.stream(ctx, m, func(r io.Reader) error { _, err := io.Copy(io.MultiWriter(out, hash), r); return err }); err != nil || hex.EncodeToString(hash.Sum(nil)) != m.Digest {
		return errBlob
	}
	return nil
}
func (v *Vault) Prune(ctx context.Context, s Scope, age time.Duration) (int, error) {
	if !v.allow(ctx, s, "prune") || age <= 0 {
		return 0, errBlob
	}
	v.mu.Lock()
	defer v.mu.Unlock()
	entries, err := fs.ReadDir(v.root.FS(), ".")
	if err != nil {
		return 0, err
	}
	n := 0
	cutoff := v.cfg.Clock().Add(-age)
	for _, e := range entries {
		if !strings.HasSuffix(e.Name(), ".meta") {
			continue
		}
		m, err := v.load(s, strings.TrimSuffix(e.Name(), ".meta"))
		if err != nil || m.State == "published" || m.Updated.After(cutoff) || v.busy[m.ID] || !v.cfg.Finalize(ctx, s, m.Upload, "prune") {
			continue
		}
		if err = v.root.Remove(m.ID + ".data"); err != nil && !os.IsNotExist(err) {
			return n, err
		}
		if err = v.root.Remove(e.Name()); err != nil {
			return n, err
		}
		n++
	}
	return n, nil
}
