package core

import (
	"bytes"
	"encoding/json"
	"net/url"

	"github.com/go-webauthn/webauthn/protocol"
	wa "github.com/go-webauthn/webauthn/webauthn"
)

type relyingParty struct{ *wa.WebAuthn }
type passkeyOwner struct {
	id, name    string
	credentials []wa.Credential
}

func (o passkeyOwner) WebAuthnID() []byte                   { return []byte(o.id) }
func (o passkeyOwner) WebAuthnName() string                 { return o.name }
func (o passkeyOwner) WebAuthnDisplayName() string          { return o.name }
func (o passkeyOwner) WebAuthnCredentials() []wa.Credential { return o.credentials }

func passkeyAdapter(origin string) relyingParty {
	u, err := url.Parse(origin)
	if err != nil || u.Scheme != "https" || u.Hostname() == "" || u.User != nil || origin != "https://"+u.Host {
		panic("invalid passkey origin")
	}
	rp, err := wa.New(&wa.Config{RPID: u.Hostname(), RPDisplayName: u.Hostname(), RPOrigins: []string{origin}})
	if err != nil {
		panic("invalid passkey configuration")
	}
	return relyingParty{rp}
}
func (p relyingParty) Begin(registration bool, id, name string) (Record, string, error) {
	var state *wa.SessionData
	var options any
	var err error
	if registration {
		options, state, err = p.BeginRegistration(passkeyOwner{id: id, name: name}, wa.WithAuthenticatorSelection(protocol.AuthenticatorSelection{UserVerification: protocol.VerificationRequired}), wa.WithResidentKeyRequirement(protocol.ResidentKeyRequirementRequired))
	} else {
		options, state, err = p.BeginDiscoverableLogin(wa.WithUserVerification(protocol.VerificationRequired))
	}
	if err != nil {
		return nil, "", err
	}
	raw, err := json.Marshal(options)
	var out Record
	if err != nil || json.Unmarshal(raw, &out) != nil {
		return nil, "", unauthenticated
	}
	encoded, err := json.Marshal(state)
	return out, string(encoded), err
}
func (p relyingParty) Verify(registration bool, id, name, credential, state string, response Record) (string, error) {
	var session wa.SessionData
	raw, err := json.Marshal(response)
	if err != nil || response == nil || json.Unmarshal([]byte(state), &session) != nil || session.UserVerification != protocol.VerificationRequired {
		return "", unauthenticated
	}
	owner := passkeyOwner{id: id, name: name}
	var updated *wa.Credential
	if registration {
		parsed, e := protocol.ParseCredentialCreationResponseBytes(raw)
		if e != nil {
			return "", unauthenticated
		}
		updated, err = p.CreateCredential(owner, session, parsed)
	} else {
		parsed, e := protocol.ParseCredentialRequestResponseBytes(raw)
		var saved wa.Credential
		if e != nil || json.Unmarshal([]byte(credential), &saved) != nil {
			return "", unauthenticated
		}
		owner.credentials = []wa.Credential{saved}
		_, updated, err = p.ValidatePasskeyLogin(func(rawID, handle []byte) (wa.User, error) {
			if !bytes.Equal(rawID, saved.ID) || !bytes.Equal(handle, owner.WebAuthnID()) {
				return nil, unauthenticated
			}
			return owner, nil
		}, session, parsed)
	}
	if err != nil || updated == nil || updated.Authenticator.CloneWarning {
		return "", unauthenticated
	}
	encoded, err := json.Marshal(updated)
	return string(encoded), err
}
