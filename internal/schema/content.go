package schema

import (
	"math"
	"reflect"
	"regexp"
	"slices"
	"strings"
)

func (f Field) Protected() bool {
	return f.Type == "secret" || f.Type == "encrypted" || f.Classification != ""
}

// Only a small balanced subset of formatting tags is accepted. No links,
// attributes, comments, styles or scripts are valid in this representation.
func richText(s string) bool {
	var stack []string
	for {
		_, tag, more := strings.Cut(s, "<")
		if !more {
			return len(stack) == 0
		}
		name, rest, ok := strings.Cut(tag, ">")
		if !ok {
			return false
		}
		s = rest
		if name == "br" {
			continue
		}
		if closing, ok := strings.CutPrefix(name, "/"); ok {
			if len(stack) == 0 || stack[len(stack)-1] != closing {
				return false
			}
			stack = stack[:len(stack)-1]
			continue
		}
		if len(stack) >= 32 || !slices.Contains([]string{"p", "strong", "em", "ul", "ol", "li", "code", "blockquote"}, name) {
			return false
		}
		stack = append(stack, name)
	}
}
func validPoint(value any) bool {
	coords, ok := value.([]any)
	if !ok || len(coords) != 2 {
		return false
	}
	lon, x := coords[0].(float64)
	lat, y := coords[1].(float64)
	return x && y && math.Abs(lon) <= 180 && math.Abs(lat) <= 90
}
func validLine(values []any) bool {
	if len(values) < 2 {
		return false
	}
	for _, p := range values {
		if !validPoint(p) {
			return false
		}
	}
	return true
}
func validGeometry(o map[string]any) bool {
	coords, ok := o["coordinates"].([]any)
	if !ok || len(o) != 2 || len(coords) == 0 {
		return false
	}
	switch o["type"] {
	case "Point":
		return validPoint(coords)
	case "LineString":
		return validLine(coords)
	case "Polygon":
		for _, item := range coords {
			ring, ok := item.([]any)
			if !ok || len(ring) < 4 || !validLine(ring) || !reflect.DeepEqual(ring[0], ring[len(ring)-1]) {
				return false
			}
		}
		return true
	}
	return false
}

func (f Field) ManagedFile() bool {
	return f.Type == "file" || f.Type == "image" || f.Type == "document"
}

var digestFormat = regexp.MustCompile(`^[a-f0-9]{64}$`)

var noticeCode = regexp.MustCompile(`^[a-zA-Z0-9][a-zA-Z0-9_./-]{2,79}$`)

func ValidNotice(code string) bool { return noticeCode.MatchString(code) }
