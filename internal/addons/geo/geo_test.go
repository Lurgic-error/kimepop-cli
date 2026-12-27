package geo

import (
	"math"
	"testing"
)

func TestSpatialRegister(t *testing.T) {
	var r Register
	if err := r.Boundary("district", "", "west", []Point{{0, 0}, {2, 0}, {2, 2}, {0, 2}, {0, 0}}); err != nil {
		t.Fatal(err)
	}
	if r.Boundary("ward", "missing", "east", nil) == nil || r.Boundary("ward", "district", "east", []Point{{0, 0}, {1, 0}, {1, 1}, {0, 1}, {0, 0}}) != nil {
		t.Fatal("hierarchy")
	}
	if math.Abs(Distance(Point{}, Point{0, 1})-111195) > 1 {
		t.Fatal("distance")
	}
	if r.Assign(Point{.5, .5}) != "east" || r.Assign(Point{3, 4}) != "" {
		t.Fatal("geofence")
	}
	if r.Record("id", Point{.5, .5}) != nil || r.Record("id", Point{}) == nil || r.Count("district") != 1 || len(r.Near(Point{.5, .501}, 120)) != 1 || len(r.Near(Point{.5, .501}, 100)) != 0 {
		t.Fatal("location")
	}
	raw, err := r.GeoJSON()
	if err != nil {
		t.Fatal(err)
	}
	var copy Register
	if copy.Import(raw) != nil || len(copy.Near(Point{.5, .5}, 1)) != 1 || copy.Import([]byte("{}")) == nil {
		t.Fatal(string(raw))
	}
}
