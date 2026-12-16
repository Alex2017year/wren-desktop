# 测试素材：更新 PPT 指标页

- `daily_metrics.csv`：30 天合成的 DAU 和收入数据，来自 github.com/meltembas/telemetry-pulse-dashboard（MIT，见 LICENSE-daily_metrics.txt）。
- `weekly-report.pptx`：用 github.com/sky-awe/minimal-elegant-ppt-skill 的模板（MIT，见 LICENSE-template.txt）做的“经营分析周报”，第 3 页是四色卡片的「2. 变现效率」，数字对应 2023-01-10 至 2023-01-16。
- 重新生成：`python3 make_fixture.py <模板 template.pptx>`（需要 python-pptx）。

界面点按测试：

```bash
npx rolldown test/smoke/deck-ui.tsx --platform node --format cjs -o /tmp/dsmoke/deck-ui.cjs
npx rolldown test/smoke/deck-smoke.ts --platform node --format cjs --external electron -o /tmp/dsmoke/deck-smoke.cjs
cp src/renderer/src/styles.css /tmp/dsmoke/
npx electron /tmp/dsmoke/deck-smoke.cjs /tmp/dsmoke test/fixtures/deck/weekly-report.pptx test/fixtures/deck/daily_metrics.csv
```
