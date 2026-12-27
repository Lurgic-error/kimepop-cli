// Package geo supports small regional WGS84 registers. Use PostGIS for
// antimeridian crossing polygons, holes and high-volume spatial queries.
package geo

import (
	"encoding/json"
	"errors"
	"math"
	"slices"
)

type Point [2]float64
type Zone struct {
	Parent, Assignee string
	Ring             []Point
	Depth            int
}
type Register struct {
	Zones map[string]Zone
	Sites map[string]Point
}

var errGeo = errors.New("invalid geographic record")

func (p Point) valid() bool { return math.Abs(p[0]) <= 180 && math.Abs(p[1]) <= 90 }
func Distance(a, b Point) float64 {
	const rad = math.Pi / 180
	x, y := math.Sin((a[1]-b[1])*rad/2), math.Sin((a[0]-b[0])*rad/2)
	return 12742000 * math.Asin(math.Sqrt(min(1, x*x+math.Cos(a[1]*rad)*math.Cos(b[1]*rad)*y*y)))
}
func (z Zone) Contains(p Point) bool {
	inside := false
	for i := 1; i < len(z.Ring); i++ {
		a, b := z.Ring[i-1], z.Ring[i]
		if (a[1] > p[1]) != (b[1] > p[1]) && p[0] < (b[0]-a[0])*(p[1]-a[1])/(b[1]-a[1])+a[0] {
			inside = !inside
		}
	}
	return inside
}
func (r *Register) Boundary(id, parent, actor string, ring []Point) error {
	if r.Zones == nil {
		r.Zones = map[string]Zone{}
	}
	if id == "" || actor == "" || r.Zones[id].Depth != 0 || parent != "" && r.Zones[parent].Depth == 0 || len(ring) < 4 || ring[0] != ring[len(ring)-1] {
		return errGeo
	}
	area := 0.0
	for i, p := range ring {
		if !p.valid() {
			return errGeo
		}
		if i > 0 {
			prev := ring[i-1]
			if math.Abs(prev[0]-p[0]) > 180 {
				return errGeo
			}
			area += prev[0]*p[1] - p[0]*prev[1]
		}
	}
	if area == 0 {
		return errGeo
	}
	r.Zones[id] = Zone{parent, actor, slices.Clone(ring), r.Zones[parent].Depth + 1}
	return nil
}
func (r Register) Assign(p Point) string {
	best := 0
	name := ""
	for _, z := range r.Zones {
		if z.Depth < best || !z.Contains(p) {
			continue
		}
		parent := z.Parent
		for parent != "" && r.Zones[parent].Contains(p) {
			parent = r.Zones[parent].Parent
		}
		if parent != "" {
			continue
		}
		if z.Depth == best && name != z.Assignee {
			name = ""
			continue
		}
		best, name = z.Depth, z.Assignee
	}
	return name
}
func (r *Register) Record(id string, p Point) error {
	if r.Sites == nil {
		r.Sites = map[string]Point{}
	}
	if _, ok := r.Sites[id]; ok || id == "" || !p.valid() {
		return errGeo
	}
	r.Sites[id] = p
	return nil
}
func (r Register) Count(zone string) int {
	n := 0
	for _, p := range r.Sites {
		if r.Zones[zone].Contains(p) {
			n++
		}
	}
	return n
}
func (r Register) Near(origin Point, metres float64) []string {
	var ids []string
	for id, p := range r.Sites {
		if origin.valid() && Distance(p, origin) <= metres {
			ids = append(ids, id)
		}
	}
	slices.Sort(ids)
	return ids
}

type feature struct {
	Type       string            `json:"type"`
	ID         string            `json:"id"`
	Properties map[string]string `json:"properties"`
	Geometry   struct {
		Type        string    `json:"type"`
		Coordinates []float64 `json:"coordinates"`
	} `json:"geometry"`
}
type collection struct {
	Type     string    `json:"type"`
	Features []feature `json:"features"`
}

func (r Register) GeoJSON() ([]byte, error) {
	c := collection{"FeatureCollection", []feature{}}
	for _, id := range r.Near(Point{}, math.Inf(1)) {
		p := r.Sites[id]
		f := feature{ID: id, Type: "Feature", Properties: map[string]string{}}
		f.Geometry.Type = "Point"
		f.Geometry.Coordinates = p[:]
		c.Features = append(c.Features, f)
	}
	return json.Marshal(c)
}
func (r *Register) Import(data []byte) error {
	var c collection
	if json.Unmarshal(data, &c) != nil || c.Type != "FeatureCollection" || c.Features == nil {
		return errGeo
	}
	var next Register
	for _, f := range c.Features {
		if f.Type != "Feature" || f.Geometry.Type != "Point" || len(f.Geometry.Coordinates) != 2 || next.Record(f.ID, Point(f.Geometry.Coordinates)) != nil {
			return errGeo
		}
	}
	r.Sites = next.Sites
	return nil
}
