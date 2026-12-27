# Count each instrumented block once, even when several test binaries cover it.
BEGIN {
    minimum["identity"] = 95
    minimum["schema"] = 90
    minimum["application"] = 85
    minimum["store"] = minimum["core"] = minimum["scaffold"] = minimum["total"] = 80
}
/^mode: / { next }
NF != 3 { bad = 1; next }
{
    statements[$1] = $2
    if ($3 > 0) hit[$1] = 1
}
END {
    for (block in statements) {
        n = split(block, path, "/")
        pkg = path[n-1]
        total[pkg] += statements[block]
        total["total"] += statements[block]
        covered[pkg] += hit[block] * statements[block]
        covered["total"] += hit[block] * statements[block]
    }
    for (pkg in minimum) {
        pct = total[pkg] ? 100 * covered[pkg] / total[pkg] : 0
        printf "%-12s %6.2f%% (minimum %d%%)\n", pkg, pct, minimum[pkg]
        if (pct < minimum[pkg]) bad = 1
    }
    exit bad
}
