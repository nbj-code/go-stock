package stock

import (
	"fmt"
	"net/url"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"

	stockdata "go-stock/backend/data"
	httpclient "go-stock/backend/data/httpclient"
	"go-stock/backend/logger"

	"github.com/tidwall/gjson"
)

// ===== 期指基差可比性指标与期限结构 =====
// 口径说明：
//   - 基差 = 对应现货指数收盘 − 合约结算价（沿用东财约定，正数表示期货贴水）；
//   - 贴水率 = 基差 / 现货收盘 × 100（%）；
//   - 年化贴水率 = −贴水率 × 365 / 距交割自然日（%），负值表示期货贴水；
//   - "持仓量"使用东财前20会员多单+空单（双边），并非全市场持仓量，界面需标注口径；
//   - 最后交易日按中金所规则取合约到期月第三个周五，遇非交易日顺延。

// FuturesTermPoint 同一时刻单个在市合约的基差结构数据。
type FuturesTermPoint struct {
	Contract       string  `json:"contract" md:"合约"`
	TradeDate      string  `json:"tradeDate" md:"数据日期"`
	ExpiryDate     string  `json:"expiryDate" md:"最后交易日"`
	DaysToExpiry   int     `json:"daysToExpiry" md:"距交割(自然日)"`
	SettlePrice    float64 `json:"settlePrice" md:"结算价"`
	SpotClose      float64 `json:"spotClose" md:"现货指数收盘"`
	Basis          float64 `json:"basis" md:"基差(点)"`
	BasisRate      float64 `json:"basisRate" md:"贴水率(%)"`
	AnnualizedRate float64 `json:"annualizedRate" md:"年化贴水率(%)"`
	OpenInterest   int64   `json:"openInterest" md:"前20会员双边持仓(手)"`
	IsMain         bool    `json:"isMain" md:"是否主力"`
}

// FuturesTermStructureResp 同品种全部在市合约按到期日排序的期限结构。
type FuturesTermStructureResp struct {
	Variety   string             `json:"variety" md:"品种"`
	IndexCode string             `json:"indexCode" md:"现货指数代码"`
	TradeDate string             `json:"tradeDate" md:"数据日期"`
	SpotClose float64            `json:"spotClose" md:"现货指数收盘"`
	Points    []FuturesTermPoint `json:"points" md:"期限结构"`
}

// thirdFridayOfMonth 到期月第三个周五。
func thirdFridayOfMonth(year int, month time.Month) time.Time {
	first := time.Date(year, month, 1, 0, 0, 0, 0, time.Local)
	offset := (int(time.Friday) - int(first.Weekday()) + 7) % 7
	return first.AddDate(0, 0, offset+14)
}

var (
	contractExpiryMu    sync.Mutex
	contractExpiryCache = map[string]time.Time{}
)

// isTradingDayQuick 带超时保护地查询交易日历：
// timor.tech 不可达时不能让界面无限等待，超时/失败均按"交易日"处理。
func isTradingDayQuick(t time.Time) bool {
	ch := make(chan bool, 1)
	go func() {
		trading, _, _, err := IsTradingDayInfo(t)
		if err != nil {
			ch <- true
			return
		}
		ch <- trading
	}()
	select {
	case trading := <-ch:
		return trading
	case <-time.After(1500 * time.Millisecond):
		return true
	}
}

// lastTradingDayOfContract 由合约代码（如 IC2612）推算最后交易日，结果进程内缓存。
func lastTradingDayOfContract(contract string) (time.Time, bool) {
	c := strings.ToUpper(strings.TrimSpace(contract))
	if len(c) < 6 {
		return time.Time{}, false
	}
	contractExpiryMu.Lock()
	if v, ok := contractExpiryCache[c]; ok {
		contractExpiryMu.Unlock()
		return v, true
	}
	contractExpiryMu.Unlock()

	yy, err := strconv.Atoi(c[len(c)-4 : len(c)-2])
	if err != nil {
		return time.Time{}, false
	}
	mm, err := strconv.Atoi(c[len(c)-2:])
	if err != nil || mm < 1 || mm > 12 {
		return time.Time{}, false
	}
	expiry := thirdFridayOfMonth(2000+yy, time.Month(mm))
	if !isTradingDayQuick(expiry) {
		// 第三个周五为节假日：顺延到下一个工作日；不再串行查询日历，避免长时间阻塞。
		for i := 0; i < 10; i++ {
			expiry = expiry.AddDate(0, 0, 1)
			if expiry.Weekday() != time.Saturday && expiry.Weekday() != time.Sunday {
				break
			}
		}
	}
	contractExpiryMu.Lock()
	contractExpiryCache[c] = expiry
	contractExpiryMu.Unlock()
	return expiry, true
}

func normalizeTradeDate(s string) string {
	s = strings.TrimSpace(s)
	if len(s) > 10 {
		s = s[:10]
	}
	if len(s) < 10 {
		return ""
	}
	return s
}

// daysBetweenTradeAndExpiry 数据交易日到最后交割日的自然日数（年化按 365 自然日）。
func daysBetweenTradeAndExpiry(tradeDate string, expiry time.Time) int {
	d := normalizeTradeDate(tradeDate)
	if d == "" {
		return 0
	}
	t, err := time.ParseInLocation("2006-01-02", d, time.Local)
	if err != nil {
		return 0
	}
	return int(expiry.Sub(t).Hours() / 24)
}

// annualizedRate 返回贴水率与年化贴水率；现货缺失或已到期时返回 0（界面显示"—"）。
func annualizedRate(basis, spot float64, days int) (rate, annualized float64) {
	if spot <= 0 || days <= 0 {
		return 0, 0
	}
	rate = basis / spot * 100
	return rate, -rate * 365 / float64(days)
}

// judgePositionSignal 量价判读：价格涨跌 + 会员持仓日变化。
func judgePositionSignal(priceChg float64, oiChg int64) string {
	switch {
	case priceChg > 0 && oiChg > 0:
		return "增仓上涨 · 多空共同进场"
	case priceChg > 0 && oiChg <= 0:
		return "减仓上涨 · 空头回补"
	case priceChg <= 0 && oiChg > 0:
		return "增仓下跌 · 空头加码"
	default:
		return "减仓下跌 · 多头平仓"
	}
}

// enrichFuturesPositionMetrics 在趋势响应出口补齐最新交易日的衍生指标。
func enrichFuturesPositionMetrics(resp *stockdata.FuturesPositionResp) {
	if resp == nil || len(resp.Rows) == 0 {
		return
	}
	expiry, ok := lastTradingDayOfContract(resp.ContractCode)
	enrichFuturesPositionMetricsWith(resp, expiry, ok)
}

// enrichFuturesPositionMetricsWith 指定交割日的纯计算版本（便于离线单测）。
func enrichFuturesPositionMetricsWith(resp *stockdata.FuturesPositionResp, expiry time.Time, expiryOK bool) {
	if resp == nil || len(resp.Rows) == 0 {
		return
	}
	last := resp.Rows[len(resp.Rows)-1]
	resp.PriceChange = last.IndexChange
	resp.OIChange = last.LongChange + last.ShortChange
	resp.PositionSignal = judgePositionSignal(resp.PriceChange, resp.OIChange)
	if expiryOK {
		resp.ExpiryDate = expiry.Format("2006-01-02")
		resp.DaysToExpiry = daysBetweenTradeAndExpiry(last.TradeDate, expiry)
	}
	resp.BasisRate, resp.AnnualizedRate = annualizedRate(last.Basis, last.IndexClose, resp.DaysToExpiry)
}

type futuresContractMeta struct {
	code   string
	month  int
	isMain bool
}

// listActiveContracts 东财 RPT_FUTU_POSITIONCODE 列出该品种当前在市合约（如 IC2611/2612/2703/2706）。
func listActiveContracts(varietyUpper string) []futuresContractMeta {
	u := "https://datacenter-web.eastmoney.com/api/data/v1/get?reportName=RPT_FUTU_POSITIONCODE&columns=ALL&pageSize=20&pageNumber=1&source=WEB&client=WEB&filter=" +
		url.QueryEscape(fmt.Sprintf("(TRADE_CODE=\"%s\")", varietyUpper))
	resp, err := httpclient.SharedHTTPClient.SetTimeout(10*time.Second).R().
		SetHeader("Host", "datacenter-web.eastmoney.com").
		SetHeader("Referer", "https://data.eastmoney.com/").
		SetHeader("User-Agent", "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/119.0.0.0 Safari/537.36").
		Get(u)
	if err != nil || resp == nil {
		logger.SugaredLogger.Warnf("期指在市合约列表获取失败 %s: %v", varietyUpper, err)
		return nil
	}
	body := string(resp.Body())
	if !gjson.Get(body, "success").Bool() {
		return nil
	}
	arr := gjson.Get(body, "result.data").Array()
	out := make([]futuresContractMeta, 0, len(arr))
	for _, item := range arr {
		code := item.Get("SECURITY_CODE").String()
		if code == "" {
			continue
		}
		main := item.Get("IS_MAINCODE")
		out = append(out, futuresContractMeta{
			code:   code,
			month:  int(item.Get("DELIVERY_MONTH").Int()),
			isMain: main.String() == "1" || main.Int() == 1,
		})
	}
	return out
}

type futuresContractSnapshot struct {
	tradeDate string
	settle    float64
	long      int64
	short     int64
}

// fetchContractSnapshot 单个合约最新一日的结算价与前20会员双边持仓。
func fetchContractSnapshot(code string) *futuresContractSnapshot {
	u := "https://datacenter-web.eastmoney.com/api/data/v1/get?reportName=RPT_FUTU_NET_POSITION&columns=ALL&pageSize=1&pageNumber=1&source=WEB&client=WEB&sortColumns=TRADE_DATE&sortTypes=-1&filter=" +
		url.QueryEscape(fmt.Sprintf("(SECURITY_CODE=\"%s\")", code))
	resp, err := httpclient.SharedHTTPClient.SetTimeout(10*time.Second).R().
		SetHeader("Host", "datacenter-web.eastmoney.com").
		SetHeader("Referer", "https://data.eastmoney.com/").
		SetHeader("User-Agent", "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/119.0.0.0 Safari/537.36").
		Get(u)
	if err != nil || resp == nil {
		return nil
	}
	item := gjson.Get(string(resp.Body()), "result.data.0")
	if !item.Exists() {
		return nil
	}
	return &futuresContractSnapshot{
		tradeDate: normalizeTradeDate(item.Get("TRADE_DATE").String()),
		settle:    item.Get("SETTLE_PRICE").Float(),
		long:      item.Get("TOTAL_LONG_POSITION").Int(),
		short:     item.Get("TOTAL_SHORT_POSITION").Int(),
	}
}

// GetFuturesTermStructure 同品种全部在市合约的期限结构（按距交割天数升序）。
// 现货收盘取该品种对应指数在持仓数据交易日的日K收盘，所有合约共用，避免再用沪深300。
func (f *FuturesPositionApi) GetFuturesTermStructure(variety string) *FuturesTermStructureResp {
	key := NormalizeFuturesVariety(variety)
	if key == "" {
		return nil
	}
	meta := futuresVarietyMetas[key]
	contracts := listActiveContracts(meta.code)
	if len(contracts) == 0 {
		return nil
	}

	result := &FuturesTermStructureResp{Variety: meta.code, IndexCode: meta.indexCode}
	tradeDate := ""
	for _, c := range contracts {
		p := FuturesTermPoint{Contract: c.code, IsMain: c.isMain}
		if expiry, ok := lastTradingDayOfContract(c.code); ok {
			p.ExpiryDate = expiry.Format("2006-01-02")
		}
		if snap := fetchContractSnapshot(c.code); snap != nil {
			p.TradeDate = snap.tradeDate
			p.SettlePrice = snap.settle
			p.OpenInterest = snap.long + snap.short
			if (c.isMain || tradeDate == "") && snap.tradeDate != "" {
				tradeDate = snap.tradeDate
			}
		}
		result.Points = append(result.Points, p)
	}
	if tradeDate == "" {
		tradeDate = time.Now().Format("2006-01-02")
	}
	result.TradeDate = tradeDate

	// 不混用不同日期：指数日K缺该交易日时，年化列留空由界面显示"—"。
	spot := fetchIndexDailyClose(meta.indexCode, 10)[tradeDate].close
	result.SpotClose = spot
	if spot <= 0 {
		logger.SugaredLogger.Warnf("期指 %s 期限结构缺少 %s 现货指数收盘，年化贴水率留空", meta.code, tradeDate)
		return result
	}
	for i := range result.Points {
		p := &result.Points[i]
		if expiry, ok := lastTradingDayOfContract(p.Contract); ok {
			p.DaysToExpiry = daysBetweenTradeAndExpiry(tradeDate, expiry)
		}
		if p.SettlePrice <= 0 {
			continue
		}
		p.SpotClose = spot
		p.Basis = spot - p.SettlePrice
		p.BasisRate, p.AnnualizedRate = annualizedRate(p.Basis, spot, p.DaysToExpiry)
	}
	sort.Slice(result.Points, func(i, j int) bool {
		return result.Points[i].DaysToExpiry < result.Points[j].DaysToExpiry
	})
	return result
}
