package application

import (
	"crypto/hmac"
	"crypto/rand"
	"sort"
	"time"

	"github.com/Lurgic-error/kimepop-cli/internal/identity"
)

// A device token suppresses an unfamiliar-login notification only. It is
// never an authentication factor. A credential change ends all device trust.
func activeDevices(user Record, now time.Time) Record {
	devices, _ := user["_kp_devices"].(Record)
	if devices == nil {
		devices = Record{}
	}
	for id, value := range devices {
		device, _ := value.(Record)
		if !instant(device, "expiresAt").After(now) || device["revision"] != user["credentialRevision"] {
			delete(devices, id)
		}
	}
	return devices
}

func (a Service) device(tx Tx, q AuthRequest) (Record, error) {
	uid := text(q.Actor, "userId")
	if a.auth.Accounts == nil || uid == "" {
		return nil, forbidden
	}
	user, err := tx.Get("users", uid)
	if err != nil || user == nil || user["isArchived"] == true || user["status"] != "active" || user["_kp_pendingActivation"] == true {
		return nil, forbidden
	}
	devices := activeDevices(user, q.Now)
	var response Record
	var event string
	switch q.Operation {
	case "devices":
		list := []Record{}
		for id, v := range devices {
			d := v.(Record)
			list = append(list, Record{"deviceId": id, "registeredAt": d["registeredAt"], "expiresAt": d["expiresAt"]})
		}
		sort.Slice(list, func(i, j int) bool { return text(list[i], "deviceId") < text(list[j], "deviceId") })
		return Record{"devices": list}, nil
	case "register-device":
		if !identity.Verify(text(q.Input, "currentPassword"), text(user, "passwordHash")) || !a.auth.Accounts.checkFactor(user, q.Now, text(q.Input, "code")) {
			return nil, q.audit(tx, "DEVICE_REGISTRATION_FAILED", uid, "reauthentication", nil)
		}
		if len(devices) >= 20 {
			return nil, bad("Device limit reached")
		}
		id, token := rand.Text(), identity.MintRefresh()
		expires := q.Now.Add(30 * 24 * time.Hour).Format(time.RFC3339Nano)
		devices[id] = Record{"digest": identity.Digest(token), "revision": user["credentialRevision"], "registeredAt": q.stamp(), "expiresAt": expires}
		response = Record{"deviceId": id, "deviceToken": token, "expiresAt": expires}
		event = "DEVICE_REGISTERED"
	case "forget-device":
		id := text(q.Input, "deviceId")
		if devices[id] == nil {
			return nil, forbidden
		}
		delete(devices, id)
		response = Record{"removed": true}
		event = "DEVICE_REMOVED"
	default:
		return nil, forbidden
	}
	user["_kp_devices"] = devices
	if err = q.save(tx, "users", uid, user); err != nil {
		return nil, err
	}
	return response, q.audit(tx, event, uid, q.Operation, nil)
}
func (p *AccountPolicy) deviceAlert(tx Tx, user Record, q AuthRequest) error {
	if p == nil || len(p.DeliveryKey) == 0 || user["_kp_devices"] == nil {
		return nil
	}
	digest := identity.Digest(text(q.Input, "deviceToken"))
	for _, v := range activeDevices(user, q.Now) {
		if hmac.Equal([]byte(digest), []byte(text(v.(Record), "digest"))) {
			return nil
		}
	}
	box, err := p.deliveryCipher()
	if err != nil {
		return err
	}
	return queueNotice(tx, q, box, AccountNotice{EventID: rand.Text(), Action: "unrecognized-device", Email: text(user, "email"), Expires: q.Now.Add(24 * time.Hour)})
}
