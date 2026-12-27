package core

import (
	"log/slog"
	"net"
	"net/http"
	"net/netip"
	"slices"
	"strconv"
	"strings"
)

type proxyTrust struct {
	hops     int
	networks []netip.Prefix
}

func parseProxy(raw string) proxyTrust {
	value := strings.ToLower(strings.TrimSpace(raw))
	if value == "" || value == "false" {
		return proxyTrust{}
	}
	if value == "true" {
		slog.Warn("TRUST_PROXY=true trusts all forwarded addresses and can bypass IP-based login limits. Configure trusted proxy networks.")
		return proxyTrust{hops: -1}
	}
	if hops, err := strconv.Atoi(value); err == nil && hops >= 0 {
		return proxyTrust{hops: hops}
	}
	var p proxyTrust
	for _, s := range strings.Split(value, ",") {
		entry := strings.TrimSpace(s)
		switch entry {
		case "loopback":
			entry = "127.0.0.0/8,::1/128"
		case "linklocal":
			entry = "169.254.0.0/16,fe80::/10"
		case "uniquelocal":
			entry = "10.0.0.0/8,172.16.0.0/12,192.168.0.0/16,fc00::/7"
		}
		for _, addr := range strings.Split(entry, ",") {
			if ip, err := netip.ParseAddr(addr); err == nil {
				p.networks = append(p.networks, netip.PrefixFrom(ip, ip.BitLen()))
				continue
			}
			subnet, err := netip.ParsePrefix(addr)
			if err != nil {
				slog.Warn("Ignoring invalid TRUST_PROXY configuration")
				return proxyTrust{}
			}
			p.networks = append(p.networks, subnet)
		}
	}
	return p
}

// Start with the TCP peer and walk right to left. Stop at the first
// untrusted hop. A malformed chain never overrides the TCP peer.
func (p proxyTrust) client(r *http.Request) string {
	if p.hops == 0 && len(p.networks) == 0 {
		return r.RemoteAddr
	}
	host, port, err := net.SplitHostPort(r.RemoteAddr)
	if err != nil {
		return r.RemoteAddr
	}
	addr, err := netip.ParseAddr(host)
	if err != nil {
		return r.RemoteAddr
	}
	chain := strings.Split(strings.Join(r.Header.Values("X-Forwarded-For"), ","), ",")
	if len(chain) > 64 {
		return r.RemoteAddr
	}
	for i := range len(chain) {
		if p.hops != -1 && i >= p.hops && !slices.ContainsFunc(p.networks, func(n netip.Prefix) bool { return n.Contains(addr.Unmap()) }) {
			break
		}
		addr, err = netip.ParseAddr(strings.TrimSpace(chain[len(chain)-1-i]))
		if err != nil || addr.Zone() != "" {
			return r.RemoteAddr
		}
	}
	return net.JoinHostPort(addr.Unmap().String(), port)
}
