"""Builds the test deck weekly-report.pptx from the MIT-licensed minimal-elegant template
(github.com/sky-awe/minimal-elegant-ppt-skill, see LICENSE-template.txt).

The numbers on "2. 变现效率" are made up, as if from an earlier week. The data that updates them,
daily_metrics.csv, is synthetic data from github.com/meltembas/telemetry-pulse-dashboard (MIT,
see LICENSE-daily_metrics.txt).

Run: python3 make_fixture.py /path/to/template.pptx
"""

import sys
from pptx import Presentation
from pptx.util import Emu, Pt
from pptx.dml.color import RGBColor
from pptx.enum.shapes import MSO_SHAPE

TEMPLATE = sys.argv[1]
INK = RGBColor(0x20, 0x38, 0x2F)
BODY = RGBColor(0x29, 0x34, 0x2F)
MUTED = RGBColor(0x58, 0x63, 0x5D)
FOUR = [RGBColor(0x2F, 0x6F, 0xDE), RGBColor(0x1E, 0x9E, 0x6A), RGBColor(0xE3, 0xA2, 0x1A), RGBColor(0xD9, 0x53, 0x4F)]

prs = Presentation(TEMPLATE)

# Keep only the cover.
ids = prs.slides._sldIdLst
for sld in list(ids)[1:]:
    prs.part.drop_rel(sld.rId)
    ids.remove(sld)

cover = prs.slides[0]
for sh in cover.shapes:
    if not sh.has_text_frame:
        continue
    t = sh.text_frame.text
    new = {
        '简约高级': '示例数据 · 仅供测试',
        '主题明确': '经营分析周报',
        '用清楚的层级': '用户规模与变现效率',
        '[演示主题': '2023 年 1 月',
        '[一句话': '数据来自开源示例',
    }
    for k, v in new.items():
        if t.startswith(k):
            runs = sh.text_frame.paragraphs[0].runs
            runs[0].text = v
            for r in runs[1:]:
                r.text = ''

blank = prs.slide_layouts[5]


def text(slide, x, y, w, h, s, size=18, color=BODY, bold=False):
    box = slide.shapes.add_textbox(Emu(x), Emu(y), Emu(w), Emu(h))
    tf = box.text_frame
    tf.word_wrap = True
    r = tf.paragraphs[0].add_run()
    r.text = s
    r.font.size = Pt(size)
    r.font.bold = bold
    r.font.color.rgb = color
    r.font.name = 'Microsoft YaHei'
    return box


def title(slide, s, sub):
    text(slide, 533400, 381000, 11125200, 590550, s, 30, INK, True)
    text(slide, 552450, 1000000, 10858500, 400050, sub, 15, MUTED)


# 1. 用户规模: numbers that must stay untouched.
s1 = prs.slides.add_slide(blank)
title(s1, '1. 用户规模', '本页数字不在这次更新范围内')
text(s1, 552450, 1800000, 10858500, 600000, '注册用户 1,204,331，月活 312,870，次日留存 38.5%', 22)

# 2. 变现效率
s2 = prs.slides.add_slide(blank)
title(s2, '2. 变现效率', '本期：2023-01-10 至 2023-01-16（对比前 7 天）')

cards = [
    ('日均 DAU', '21,406', '环比 +8.2%'),
    ('周总收入', '$32,118', '环比 +5.6%'),
    ('内购收入占比', '71.4%', '环比 +1.2pp'),
    ('ARPDAU', '$0.214', '环比 -2.3%'),
]
x0, y0, cw, ch, gap = 552450, 1600000, 2590800, 1500000, 165100
for i, (label, value, delta) in enumerate(cards):
    x = x0 + i * (cw + gap)
    card = s2.shapes.add_shape(MSO_SHAPE.ROUNDED_RECTANGLE, Emu(x), Emu(y0), Emu(cw), Emu(ch))
    card.fill.solid()
    card.fill.fore_color.rgb = FOUR[i]
    card.line.fill.background()
    card.text_frame.text = ''
    text(s2, x + 152400, y0 + 120000, cw - 304800, 400000, label, 15, RGBColor(0xFF, 0xFF, 0xFF))
    text(s2, x + 152400, y0 + 480000, cw - 304800, 600000, value, 30, RGBColor(0xFF, 0xFF, 0xFF), True)
    text(s2, x + 152400, y0 + 1050000, cw - 304800, 350000, delta, 13, RGBColor(0xFF, 0xFF, 0xFF))

rows = [
    ('收入构成（美元）', '本期', '上期', '环比'),
    ('内购收入', '$22,930', '$21,005', '+9.2%'),
    ('广告收入', '$9,188', '$9,412', '-2.4%'),
    ('总收入', '$32,118', '$30,417', '+5.6%'),
]
tbl = s2.shapes.add_table(4, 4, Emu(552450), Emu(3350000), Emu(10858500), Emu(1700000)).table
for r, row in enumerate(rows):
    for c, v in enumerate(row):
        cell = tbl.cell(r, c)
        cell.text = v
        for p in cell.text_frame.paragraphs:
            for run in p.runs:
                run.font.size = Pt(15)
                run.font.name = 'Microsoft YaHei'

text(s2, 552450, 5300000, 10858500, 450000, '本期总收入环比增长 5.6%，主要来自内购。', 18, INK, True)
text(s2, 552450, 6457950, 10001250, 247650, '资料来源：daily_metrics.csv', 11, MUTED)

prs.save('weekly-report.pptx')
print('ok')
