package documents

import (
	"slices"
	"time"
)

type Publication struct {
	Template         Template
	Author, Reviewer string
	Published        time.Time
}
type Templates struct {
	Tenant  string
	Library map[string][]Publication
}

func (t *Templates) Publish(p Operator, tpl Template, author string) error {
	if t.Tenant == "" || p.Tenant != t.Tenant || p.ID == "" || p.Automated || p.ID == author || author == "" || !slices.Contains(p.Grants, "publishTemplate") || !code.MatchString(tpl.Name) || tpl.Version <= 0 {
		return errDocument
	}
	if t.Library == nil {
		t.Library = map[string][]Publication{}
	}
	items := t.Library[tpl.Name]
	if n := len(items); n > 0 && items[n-1].Template.Version >= tpl.Version {
		return errDocument
	}
	tpl.Blocks = slices.Clone(tpl.Blocks)
	tpl.Columns = slices.Clone(tpl.Columns)
	t.Library[tpl.Name] = append(items, Publication{tpl, author, p.ID, time.Now().UTC()})
	return nil
}
func (t Templates) Render(p Operator, name string, version int, format string, in Input) ([]byte, error) {
	for _, item := range t.Library[name] {
		if item.Template.Version == version {
			return item.Template.Render(p, t.Tenant, format, in)
		}
	}
	return nil, errDocument
}
