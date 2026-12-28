//go:build cgo && !(windows && arm64)

package db

import (
	"database/sql"
	"testing"

	_ "github.com/duckdb/duckdb-go/v2"
)

// TestOrderFlowAfterClosePredicateSQL 验证「收盘后定稿」判定表达式在 DuckDB 裸 TIMESTAMP
// 语义下的正确性：DuckDB 的 TIMESTAMP 是无时区墙钟（current_timestamp 按 session 时区
// Asia/Shanghai 落库），而 Go 驱动扫出来打的是 UTC 标记——若在 Go 侧按绝对时刻比较，
// UTC+8 下会正好偏 8 小时，把盘中 09:45 写入的标记误判为「已收盘定稿」。
// 这里直接用与生产同一份 SQL 片段在内存库上验证，避免测试与生产逻辑分叉。
func TestOrderFlowAfterClosePredicateSQL(t *testing.T) {
	conn, err := sql.Open("duckdb", "")
	if err != nil {
		t.Fatalf("open duckdb: %v", err)
	}
	defer conn.Close()

	if _, err = conn.Exec(`CREATE TABLE orderflow_daily_meta (
		trade_date   VARCHAR PRIMARY KEY,
		row_count    BIGINT,
		completed_at TIMESTAMP,
		scope        VARCHAR DEFAULT 'all'
	)`); err != nil {
		t.Fatalf("create meta table: %v", err)
	}
	// 盘中 09:45 写入的标记（当日盘中手动执行的典型值）
	if _, err = conn.Exec(`INSERT INTO orderflow_daily_meta VALUES
		('2026-12-28', 5575, CAST('2026-12-28 09:45:39' AS TIMESTAMP), 'all')`); err != nil {
		t.Fatalf("insert intraday marker: %v", err)
	}
	// 盘后 15:40 写入的标记（正常定稿）
	if _, err = conn.Exec(`INSERT INTO orderflow_daily_meta VALUES
		('2026-12-27', 5575, CAST('2026-12-27 15:40:05' AS TIMESTAMP), 'all')`); err != nil {
		t.Fatalf("insert after-close marker: %v", err)
	}

	cases := []struct {
		tradeDate string
		want      bool
		desc      string
	}{
		{"2026-12-28", false, "盘中 09:45 写入的标记不算当日定稿"},
		{"2026-12-27", true, "盘后 15:40 写入的标记算当日定稿"},
		{"2026-12-26", false, "无完成标记的日期不算定稿"},
	}
	for _, c := range cases {
		var got sql.NullBool
		err := conn.QueryRow(`SELECT `+orderFlowAfterClosePredicateSQL("")+
			` FROM orderflow_daily_meta WHERE trade_date = ?`, c.tradeDate).Scan(&got)
		if err != nil {
			if c.want {
				t.Errorf("%s: 查询失败（期望存在完成标记）: %v", c.desc, err)
			}
			continue
		}
		if got.Bool != c.want {
			t.Errorf("%s: afterClose = %v, want %v", c.desc, got.Bool, c.want)
		}
	}

	// LEFT JOIN 未命中时表达式必须能安全扫描到 bool（不能返回 NULL）
	rows, err := conn.Query(`
		SELECT d.trade_date,
			COALESCE(m.row_count, 0) > 0
			AND ` + orderFlowAfterClosePredicateSQL("m") + `
		FROM (SELECT UNNEST(['2026-12-28','2026-12-27','2026-12-26']) AS trade_date) d
		LEFT JOIN orderflow_daily_meta m ON m.trade_date = d.trade_date
		ORDER BY d.trade_date DESC`)
	if err != nil {
		t.Fatalf("left join query: %v", err)
	}
	defer rows.Close()
	got := map[string]bool{}
	for rows.Next() {
		var d string
		var complete bool
		if err = rows.Scan(&d, &complete); err != nil {
			t.Fatalf("扫描 LEFT JOIN 结果失败（NULL 无法转 bool）: %v", err)
		}
		got[d] = complete
	}
	if err = rows.Err(); err != nil {
		t.Fatalf("rows err: %v", err)
	}
	want := map[string]bool{"2026-12-28": false, "2026-12-27": true, "2026-12-26": false}
	for d, w := range want {
		if got[d] != w {
			t.Errorf("%s: complete = %v, want %v", d, got[d], w)
		}
	}
}
