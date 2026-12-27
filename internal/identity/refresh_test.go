package identity

import "testing"

func TestRefreshDigestBinding(t *testing.T) {
	token := MintRefresh()
	if !MatchesRefresh(token, Digest(token)) {
		t.Fatal("valid token rejected")
	}
	for _, tc := range [][2]string{{"", Digest("")}, {token, Digest(MintRefresh())}, {token, ""}, {token, Digest(token) + "00"}} {
		if MatchesRefresh(tc[0], tc[1]) {
			t.Error("invalid refresh binding")
		}
	}
}
