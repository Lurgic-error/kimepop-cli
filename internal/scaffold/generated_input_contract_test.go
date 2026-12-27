package scaffold

import "testing"

// A client can set the inputs to a calculation, never its result or the
// generated number. Reject the entire change, even alongside writable fields.
func TestGeneratedInputContract(t *testing.T) {
	api := linkedAPI(t, map[string]string{"parcel": `{
		"name":"parcel","validateCreate":true,"fields":{
			"start":"dateOnly!","days":"integer!",
			"serial":{"type":"sequence","numbering":{"format":"P-{number}","gapless":true}},
			"due":{"type":"dateOnly","computed":{"op":"addDays","args":["start","days"],"version":1}},
			"note":{"type":"string","internal":true}
		}
	}`})
	const path = "/api/v1/parcels"
	const values = `"start":"2024-02-28","days":1`
	const valid = "{" + values + "}"
	for _, value := range []string{`"serial":"P-7"`, `"serial":null`, `"due":"2024-03-15"`} {
		invalid := "{" + values + "," + value + "}"
		api.json("POST", path, invalid, 400)
		api.json("POST", path+"/validate", invalid, 400)
		api.json("POST", path+"/bulk", `{"items":[`+valid+","+invalid+"]}", 400)
	}
	api.json("POST", path+"/validate", valid, 200)
	// Ordinary undeclared and internal fields retain the standard projection.
	first := api.json("POST", path, "{"+values+`,"unknown":true,"note":"ignored"}`, 201)
	if first["serial"] != "P-1" || first["due"] != "2024-02-29" || first["note"] != nil || first["unknown"] != nil {
		t.Fatal("invalid input changed the first number, calculation or projected fields")
	}
	target := path + "/" + first["parcelId"].(string)
	api.json("PATCH", target, `{"days":2,"serial":"P-9"}`, 400)
	api.json("PATCH", target, `{"days":2,"due":null}`, 400)
	updated := api.json("PATCH", target, `{"days":2,"version":1}`, 200)
	if updated["serial"] != "P-1" || updated["due"] != "2024-03-01" {
		t.Fatal("valid update changed the number or skipped recalculation")
	}
}
