package analytics

import (
	"database/sql"
	"math"
	"reflect"
	"testing"
)

func TestQuerySet(t *testing.T) {
	rows := []Row{{"key": "a", "area": "West", "n": 10, "secret": 1}, {"key": "b", "area": "East", "n": 2}, {"key": "c", "area": "West", "n": 5}}
	base := Query(rows, "key", "area", "n")
	got, err := base.Filter(Any(Where("n", "gt", 8), All(Where("area", "icontains", "west"), Not(Where("key", "exact", "b"))))).OrderBy("-n").Values("key").Slice(0, 2).List()
	if err != nil || !reflect.DeepEqual(got, []Row{{"key": "a"}, {"key": "c"}}) {
		t.Fatal(got, err)
	}
	all, err := base.List()
	if len(all) != 3 || err != nil || all[0]["secret"] != nil {
		t.Fatal(all, err)
	}
	for _, bad := range []QuerySet{Query(nil, "key").Filter(Where("secret", "gt", 0)), base.Values("secret"), base.OrderBy("secret"), base.Slice(-1, 2), base.Filter(Where("key", "invalid", 1))} {
		if _, err := bad.List(); err == nil {
			t.Fatal("unsafe query")
		}
	}
	groups, err := base.GroupBy("area").Aggregate(map[string]Measure{"total": {"sum", "n"}, "count": {"count", ""}}).Filter(Where("count", "gt", 1)).List()
	if err != nil || !reflect.DeepEqual(groups, []Row{{"area": "West", "total": float64(15), "count": 2}}) {
		t.Fatal(groups, err)
	}
	target := Query([]Row{{"label": "West", "district": "D1", "secret": "x"}}, "label", "district")
	joined, err := base.Join(target, "area", "label", map[string]string{"code": "district"}, false).Values("code").Distinct().List()
	if err != nil || !reflect.DeepEqual(joined, []Row{{"code": "D1"}}) {
		t.Fatal(joined, err)
	}
	if _, err := base.Join(target, "area", "label", map[string]string{"code": "secret"}, true).List(); err == nil {
		t.Fatal("private join")
	}
}

func TestQuerySetValidation(t *testing.T) {
	q := Query([]Row{{"code": "A"}, {"code": "B"}}, "code")
	for name, query := range map[string]QuerySet{
		"repeated order":     q.OrderBy("code", "-code"),
		"prototype alias":    q.Join(q, "code", "code", map[string]string{"constructor": "code"}, true),
		"unassigned row":     Query([]Row{nil}, "code"),
		"invalid UTF-8":      Query([]Row{{"code": string([]byte{255})}}, "code"),
		"duplicate target":   q.Join(Query([]Row{{"code": 1}, {"code": float64(1)}}, "code"), "code", "code", map[string]string{"other": "code"}, true),
		"unsupported scalar": Query([]Row{{"code": []string{"private"}}}, "code"),
		"invalid numeric":    Query([]Row{{"code": math.NaN()}}, "code"),
		"excess precision":   Query([]Row{{"code": int64(1) << 54}}, "code"),
		"duplicate output":   q.GroupBy("code").Aggregate(map[string]Measure{"code": {"count", ""}}),
		"bad type":           q.GroupBy().Aggregate(map[string]Measure{"total": {"sum", "code"}}),
		"join budget":        longQuery(q, 32).Join(longQuery(q, 32), "code", "code", map[string]string{"other": "code"}, false),
	} {
		if rows, err := query.List(); err == nil || rows != nil {
			t.Errorf("accepted %s", name)
		}
	}
}

func longQuery(q QuerySet, n int) QuerySet {
	for range n {
		q = q.Values("code")
	}
	return q
}

func TestQuerySetMembershipSnapshot(t *testing.T) {
	keys := []any{"A", 1}
	p := Where("code", "in", keys)
	q := Query([]Row{{"code": "A"}, {"code": "B"}, {"code": float64(1)}}, "code")
	branch := q.Filter(p)
	keys[0] = "B"
	result, err := branch.List()
	if err != nil || !reflect.DeepEqual(result, []Row{{"code": "A"}, {"code": float64(1)}}) {
		t.Fatal("membership changed after construction")
	}
	result[0]["code"] = "changed"
	if x, err := branch.First(); err != nil || x["code"] != "A" {
		t.Fatal("reused result row")
	}
}

func TestQuerySetGroupsAndLeftJoin(t *testing.T) {
	q := Query([]Row{{"code": "b", "n": 2}, {"code": "c", "n": nil}, {"code": "a", "n": 0}, {"code": "a", "n": math.Copysign(0, -1)}}, "code", "n")
	if n, err := q.Values("n").Distinct().Count(); err != nil || n != 3 {
		t.Error("zero and negative zero should compare equal")
	}
	values, err := q.GroupBy("n").Aggregate(map[string]Measure{"rows": {"count", ""}}).OrderBy("-n").List()
	if err != nil || len(values) != 3 || values[1]["rows"] != 2 || values[2]["n"] != nil {
		t.Error("grouping or null order mismatch", err)
	}
	labels := Query([]Row{{"code": "a", "label": "Alpha"}, {"code": nil, "label": "unused"}}, "code", "label")
	joined := q.Join(labels, "code", "code", map[string]string{"area": "label"}, true)
	if n, err := joined.Filter(Where("area", "isnull", true)).Count(); err != nil || n != 2 {
		t.Error("left join missing target mismatch")
	}
	if n, err := joined.Exclude(Where("code", "exact", "a")).Count(); err != nil || n != 2 {
		t.Error("exclude mismatch")
	}
}

func TestQuerySetAggregateAndHaving(t *testing.T) {
	metrics := map[string]Measure{"total": {"sum", "units"}, "avg": {"avg", "units"}, "min": {"min", "units"}, "max": {"max", "units"}, "entries": {"count", "units"}, "rows": {"count", ""}}
	got, err := Query(nil, "units").Aggregate(metrics).First()
	if err != nil || !reflect.DeepEqual(got, Row{"total": nil, "avg": nil, "min": nil, "max": nil, "entries": 0, "rows": 0}) {
		t.Fatal("invalid empty aggregate", err)
	}
	got, err = Query([]Row{{"units": 2}, {"units": nil}, {"units": 1}}, "units").Aggregate(metrics).Having(Where("entries", "gte", 2)).First()
	if err != nil || !reflect.DeepEqual(got, Row{"total": 3.0, "avg": 1.5, "min": 1.0, "max": 2.0, "entries": 2, "rows": 3}) {
		t.Fatal("aggregate mismatch", err)
	}
}

func TestQuerySetSetOperations(t *testing.T) {
	a := Row{"code": "a", "n": 1}
	b := Row{"code": "b", "n": nil}
	c := Row{"code": "a", "n": "1"}
	d := Row{"code": "d", "n": 2}
	left := Query([]Row{b, a, b, c, a}, "code", "n")
	right := Query([]Row{{"code": "a", "n": 1.0}, d, {"code": "b"}, d}, "code", "n")
	empty := Query(nil, "code", "n")
	for _, tc := range []struct {
		query QuerySet
		want  []Row
	}{
		{left.Union(right), []Row{b, a, c, d}},
		{left.Intersection(right), []Row{b, a}},
		{left.Difference(right), []Row{c}},
		{left.Union(empty), []Row{b, a, c}},
		{left.Difference(left), []Row{}},
		{empty.Intersection(left), []Row{}},
		{left.Union(right).Filter(Where("code", "exact", "a")), []Row{a, c}},
	} {
		got, err := tc.query.List()
		if err != nil || !reflect.DeepEqual(got, tc.want) {
			t.Fatalf("got %v, want %v, err %v", got, tc.want, err)
		}
	}
	if n, err := left.Count(); err != nil || n != 5 {
		t.Fatal("changed source branch")
	}
}

func TestQuerySetInQuery(t *testing.T) {
	left := Query([]Row{{"code": nil}, {"code": 1}, {"code": "1"}, {"code": "x"}, {"code": 1}}, "code")
	other := Query([]Row{{"key": nil}, {"key": "x", "hidden": "private"}, {"key": 1.0}, {"key": 1}}, "key")
	got, err := left.InQuery("code", other, "key").List()
	if err != nil || !reflect.DeepEqual(got, []Row{{"code": 1}, {"code": "x"}, {"code": 1}}) {
		t.Fatal("membership subquery result", got, err)
	}
	if ok, err := left.InQuery("code", other.Slice(0, 0), "key").Exists(); err != nil || ok {
		t.Fatal("empty target matched")
	}
	for _, q := range []QuerySet{left.InQuery("code", other, "hidden"), left.InQuery("missing", other, "key")} {
		if _, err := q.List(); err == nil {
			t.Fatal("unknown field accepted")
		}
	}
}

func TestQuerySetCombinedLimits(t *testing.T) {
	ids := make([]Row, 10000)
	for i := range ids {
		ids[i] = Row{"code": i}
	}
	q := Query(ids, "code")
	one := Query(ids[:1], "code")
	empty := Query(nil, "code", "n")
	for _, op := range []func(QuerySet, QuerySet) QuerySet{QuerySet.Union, QuerySet.Intersection, QuerySet.Difference, func(a, b QuerySet) QuerySet { return a.InQuery("code", b, "code") }} {
		for _, bad := range []QuerySet{op(q, one), op(longQuery(one, 32), longQuery(one, 32)), op(one, Query([]Row{nil}, "code"))} {
			if _, err := bad.List(); err == nil {
				t.Fatal("accepted invalid input or exceeded budget")
			}
		}
		if _, err := op(q.Slice(0, 9999), one).List(); err != nil {
			t.Fatal("rejected valid 10000 row operation", err)
		}
		if _, err := op(longQuery(one, 31), longQuery(one, 32)).List(); err != nil {
			t.Fatal("rejected valid 64 step operation", err)
		}
	}
	for _, op := range []func(QuerySet, QuerySet) QuerySet{QuerySet.Union, QuerySet.Intersection, QuerySet.Difference} {
		if _, err := op(empty, empty.Values("n", "code")).List(); err == nil {
			t.Fatal("mismatched ordered columns accepted")
		}
		if _, err := op(empty, one).List(); err == nil {
			t.Fatal("extra column accepted")
		}
	}
}

func TestQuerySetStableSource(t *testing.T) {
	input := []Row{{"units": 5}}
	branch := Query(input, "units")
	input[0]["units"] = 9
	row, _ := branch.First()
	row["units"] = 2
	if got, err := branch.First(); err != nil || got["units"] != 5 {
		t.Fatal(got, err)
	}
}

func TestQuerySetWindows(t *testing.T) {
	data := Query([]Row{{"n": 5, "part": "a"}, {"n": 2, "part": "a"}, {"n": 5, "part": "a"}, {"n": 4, "part": "b"}, {"n": nil, "part": "a"}}, "n", "part")
	p, o := []string{"part"}, []string{"-n"}
	rows, err := data.Window("position", "rank", p, o, "").Window("dense", "dense_rank", p, o, "").Window("row", "row_number", p, o, "").Window("total", "running_sum", p, o, "n").List()
	if err != nil {
		t.Fatal(err)
	}
	var got [][]any
	for _, r := range rows {
		got = append(got, []any{r["position"], r["dense"], r["row"], r["total"]})
	}
	if !reflect.DeepEqual(got, [][]any{{1, 1, 1, 5.0}, {1, 1, 2, 10.0}, {1, 1, 1, 4.0}, {3, 2, 3, 12.0}, {4, 3, 4, 12.0}}) {
		t.Fatal(got)
	}
	for _, q := range []QuerySet{data.Window("n", "rank", p, o, ""), data.Window("x", "running_sum", p, o, "secret"), data.Window("x", "rank", []string{"secret"}, o, ""), data.Window("x", "rank", nil, nil, ""), data.Window("x", "running_sum", nil, o, "part")} {
		if _, err := q.List(); err == nil {
			t.Fatal("accepted invalid window")
		}
	}
}

func TestQuerySetSnapshotRead(t *testing.T) {
	q := Query([]Row{{"id": "a", "units": 10, "region": "west"}, {"id": "b", "units": 2, "region": "west"}, {"id": "c", "units": 4, "region": "east"}}, "id", "units", "region")
	ordered := q.OrderBy("-units").Slice(1, 3)
	if got, err := ordered.ValuesList("id"); err != nil || !reflect.DeepEqual(got, []any{"c", "b"}) {
		t.Fatal(got, err)
	}
	if got, err := ordered.Last(); err != nil || got["id"] != "b" {
		t.Fatal(got, err)
	}
	if got, err := ordered.Get(Where("id", "exact", "c")); err != nil || got["units"] != 4 {
		t.Fatal(got, err)
	}
	if _, err := q.Get(); err != ErrMultipleRows {
		t.Fatal(err)
	}
	if _, err := ordered.Get(Where("id", "exact", "a")); err != sql.ErrNoRows {
		t.Fatal(err)
	}
	if got, err := q.Slice(0, 0).Last(); err != nil || got != nil {
		t.Fatal(got, err)
	}
	index, err := ordered.InBulk("id")
	if err != nil || len(index) != 2 || index["b"]["units"] != 2 {
		t.Fatal(index, err)
	}
	index["b"]["units"] = 999
	next, err := ordered.InBulk("id")
	if err != nil || next["b"]["units"] != 2 {
		t.Fatal(next, err)
	}
	if _, err := q.InBulk("region"); err == nil {
		t.Fatal("duplicate key")
	}
	if _, err := q.Slice(0, 0).InBulk("secret"); err == nil {
		t.Fatal("unknown key")
	}
	if _, err := q.Slice(0, 0).ValuesList("secret"); err == nil {
		t.Fatal("unknown field")
	}
	if _, err := q.Get(Where("secret", "exact", 1)); err == nil || err == sql.ErrNoRows {
		t.Fatal("unknown filter")
	}
}
