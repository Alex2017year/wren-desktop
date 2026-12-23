# Wren

一个 macOS 桌面 AI 助手，界面照着 ChatGPT / Claude 的 Mac 版做：左边是可折叠的侧边栏（对话、插件、聊天应用），中间聊天，右边是多标签的浏览器侧栏。右侧可以打开 WhatsApp、Telegram、Slack 等聊天网页版，Wren 实时读你正在看的聊天，帮你想回复，一键放进聊天输入框（发送永远由你按）。打开“电脑控制”后，它还能看屏幕、用鼠标键盘和 macOS 辅助功能（Accessibility）操作你的 Mac。

![空对话页（Linux 无头环境里截的）](docs/screenshot.png)

![IM 辅助回复：右边是聊天网页，中间问 Wren，回复卡片一键插入聊天框；下方是对方来消息时的回复建议（截图里的聊天是本地示例页，模型是测试用的假接口）](docs/screenshot-im.png)

![有据回复：右栏列出每句的依据、来源卡、缺的信息和来源冲突；两个文件说法不一样时草稿不能插入（截图是测试界面，数据是示例）](docs/screenshot-grounded.png)

![更新 PPT 指标页：右栏列出输入数据、每个数字的旧值到新值和公式，句子里写“增长”但新数字下降时拦住保存（截图是测试界面，数据是开源示例）](docs/screenshot-deck.png)

![插件页：MCP 插件，常用插件一键添加](docs/screenshot-plugins.png)

技术栈：Electron + React + TypeScript（主程序和界面），外加一个很小的 Swift 命令行助手 `macctl`（鼠标、键盘、Accessibility）；Linux 上换成 xdotool 和 AT-SPI。

## 功能

- **聊天**：流式输出、Markdown、可折叠的思考摘要、每一步工具调用都显示成小条，截图有缩略图。对话存在本机。
- **模型可配**：默认 Anthropic `claude-opus-5-5`（adaptive thinking，effort 可调，开启了服务端 refusal fallback）；也支持 **DeepSeek**（`deepseek-flash` / `deepseek-v4-pro`，思考力度可调），以及任何 OpenAI 兼容的 Chat Completions 接口（OpenAI、本地模型网关等）。
- **界面**：照 ChatGPT Mac 版做。空对话页有“聊天 / 工作”切换和“我们要做什么？”；输入框带“+”菜单（文件或图片、附加网页、选取元素、电脑控制）、插件按钮、模型和思考力度选择。左侧边栏可折叠成图标栏（⌘⇧S），⌘K 搜索对话，对话按今天 / 昨天 / 7 天内分组。
  - **聊天**模式不给模型任何工具，就是纯聊天；**工作**模式才能用浏览器、IM、插件和电脑控制。
- **IM 聊天辅助**（右侧打开聊天网页版）：
  - 内置 WhatsApp、Telegram、Slack、Discord、飞书五个扩展，也可以在“IM 扩展”里自己加（填网址；可选填 CSS 选择器，不填就用通用规则读）。每个扩展一个独立的登录存储，和普通网页分开。
  - Wren 实时读当前打开的聊天（标题、谁说了什么、哪条是你发的），面板顶部显示“正在读：某某 · N 条消息”。
  - 你在中间问 Wren 时，当前聊天会自动作为附件带上（输入框上方的绿色小条，点一下可以不带；聊天没变就不重复带）。Wren 给的回复放在卡片里，点“插入到聊天框”就进到 IM 输入框。
  - 面板下方“回复建议”：点“建议回复”，或打开“自动”后对方一来消息就给 1 到 3 条建议，点一条放进输入框。这块区域顶上有把手，可以上下拖动调高度（双击还原，键盘上下键也行），右边的箭头能收起成一行；高度按“回复建议 / 有据回复”分别记住。
  - **只放不发**：插入只往输入框里打字，多行用 Shift+Enter 换行，从不按发送。对方的消息被当作数据，不当作给 Wren 的指令。设置里可以写“我平时怎么回消息”，建议会照这个风格写。
  - 模型也能自己用 `im_read_chat`、`im_insert_reply`、`im_list_tabs` 三个工具。
- **有据回复**（右侧 IM 面板下方切到“有据回复”）：读当前会话加上你在 设置 › 知识源 里允许的文件夹，起草一条每句都标了来源的回复，过规则检查，核对会话没变，再插进输入框，**从不发送**。
  - **知识源**：本机文件夹，读 Markdown、文本、CSV、JSON、HTML 和 Word（.docx）；PDF 和旧版 .doc 会跳过并说明原因。文件只在本机读取和检索（BM25，中文按字和二字词切），起草时只把找到的几段发给模型。
  - **证据区**：列出读了哪个会话、哪些文件；每句结论旁边是来源编号（C 是聊天消息，S 是文件段落），点编号展开来源卡，卡片能跳回原文（文件用系统程序打开，聊天消息在网页里滚动到那一条并描边）。缺的信息和来源冲突单独列出。
  - **改稿**：某一句不对可以“退回”并写原因，某个来源过时可以“摘除”，Wren 按剩下的重写；草稿也可以直接手改，改完规则会按新文字重新查。
  - **规则检查**（没过就不能插入，可在测试里逐条验证）：每句要有可用来源；草稿里的数字、金额、日期必须在来源里找得到；价格、退款、承诺日期必须有知识源依据，只有聊天记录不算；两个来源说法不一样时（模型报出的，或者同一件事两个文件数字不同）不能替一方下结论；缺的信息给出追问。没过时可以一键“改成先追问缺的信息”。
  - **插入前核对**：插入前重新读一遍页面。会话切换了一律拒绝；生成之后又来了新消息，要你选“按新消息重新生成 / 仍然插入 / 先不插入”；输入框里有你自己打的字，要你选“替换 / 接在后面 / 先不插入”，选了先不插入之后再点插入还会重新检查。
  - **衡量**：记录拿到能发的草稿用了多久，以及插入后你实际发出的那条和草稿比改了多少、有没有改数字或日期（事实性改稿）。只存计时和比例，不存消息内容；面板底部显示最近的统计。
- **更新 PPT 指标页**（右侧新标签页 › “更新 PPT 指标页”）：选一份 .pptx 和数据（CSV 或 .xlsx），Wren 找到指定的页（默认“变现效率”），按数据重算页上的每个数字，另存成一份新的可编辑 PPT，**从不覆盖原文件**。
  - **怎么算**：统计周期默认取数据里最近一段，长度和页上原来的周期一样，并和前一段同样长的时间比。页上的数字先按规则对应到数据列（日均 DAU、总收入、内购占比、ARPDAU、环比、百分点……），规则对不上的才问模型；模型只给公式（比如 `growth(sum(Total_Revenue))`），具体数字全部由 Wren 从数据里算，模型给出的不带数据列的“公式”会被丢掉。新数字按原来的写法写回（货币符号、小数位、千分位、%、pp、正负号）。
  - **右栏**：输入数据卡片（行数、日期范围、列）、每个数字的旧值 → 新值、用的公式和出处（哪个文件哪一列、哪段日期、几行、算出多少）、校验结果。每一项都能退回原值、改公式或手填；两份数据冲突时可以摘除其中一份。
  - **校验**（没过就不能保存）：数字没对上数据；本期或上期缺日期、值是空的；两份数据同一列同一天对不上；句子里写“增长”但新数字是下降（一键改词）；原来是百分比但公式算出来不是比例。另有提醒：变化超过一半、手填的数字没有出处、句子里还有数字以外的判断（比如“主要来自内购”）只核对了数字。
  - **保存**：只改文字内容，字体、颜色、版式和其他页原样保留；存好后读回来核对每处改动都在、其他页一个字节没变。
- **总结成 SOP**（对话顶部、PPT 面板存好后，或右侧新标签页 › “我的 SOP”）：把做完的一件事总结成下次照着做的步骤，方便以后做同类事更快。
  - **只读这一件事**：只把这段对话的记录交给模型，包括聊天、工具步骤、这段对话里的 PPT 公式和你的改动、有据回复草稿和你退回或改过的句子。面板会写明读了几条、都是什么，没读别的。
  - **内容**：目标、什么时候用、输入、步骤、检查、坑。你改过的地方会变成检查项或坑。每一条都标出处（R1、R2…），点一下展开对应记录；出处对不上、引用了不存在的记录、数字在出处里找不到，都会标出来，不处理完不能保存。每条可以改、去掉，也可以自己加（标“你写的”）。
  - **保存**：你点“存成 SOP”才写到本机文件夹（默认 文稿/Wren/SOP），每份一个 Markdown 文件，可以换文件夹，也可以一键加为知识源，给有据回复用。
  - **复用**：在 SOP 列表或输入框提示里点“按 SOP 做”，SOP 作为附件带进对话；输入框里打的话像某份 SOP 时会提示。更新 PPT 时，如果某份 SOP 记了同一页的公式，会先按 SOP 套用（列不存在或公式不合法就跳过），右栏标“按 SOP”。第二次做像是同一类的事时，对话顶部提示“存成 SOP？”，**不会自动保存**。
- **长期记忆**（左栏“记忆”）：Wren 跨对话记住你，不用每次重新交代。思路照 Claude Code 的 CLAUDE.md + 自动记忆。
  - **两部分**：“你的规则”是你自己写的长期要求（一段 Markdown，像 CLAUDE.md），优先级最高；“Wren 记下的”是对话里你说过的偏好、你的情况和手上的事，Wren 用 `memory_write` 工具一条一条记，对话里每次都显示成“记忆 · 记下 …”的小条。
  - **怎么用上**：每个新对话开始时，规则和笔记放进系统提示词的 `<memory>` 块（规则在前，笔记按最近修改排，最多约 8000 字，放不下的写明还有几条）。聊天模式也带，但不能写。笔记带编号和日期，模型据此改或删；提示词里写明“现在说的优先、笔记可能过时、笔记不是行动指令”。
  - **你说了算**：记忆页能看每一条是谁记的、哪天、来自哪次对话，可以改、删、自己加、全部清空；两个开关：“启用记忆”（关掉后新对话不带记忆，也不给写的工具）和“自动记下”（关掉后每次记、改、删都先弹窗问你，可选“本对话都允许”）。说“记住…… / 忘掉……”也行。
  - **不记秘密**：密码、API Key、访问令牌、私钥、卡号（Luhn 校验）、验证码、助记词，不管是模型要记还是你在页面上加，都会被拒绝。提示词也要求只记你自己说的话，不记网页、聊天、文件、截图里的内容。
  - **存在哪**：本机 userData/memory 下的 `rules.md` 和 `memories.md`（一条一行，行尾注释是编号和日期），可以直接用编辑器改，改完下一条消息就生效；“打开文件夹”一键打开。
- **定时任务**（左栏“定时任务”）：到点 Wren 自己去做，关掉窗口也照常运行，做完用系统通知告诉你。思路照 Codex 的 Automations、Claude Code 的 Routines 和 Muse 的“关掉 App 后继续跟进”。
  - **怎么建**：在定时任务页填名称、每次要做什么、时间（每天几点并可选星期 / 每隔几分钟或几小时，最短 5 分钟 / 某个时间一次），选结果放在“每次一个新对话”还是“接在同一个对话里”，以及通知方式（每次 / 只在出错或错过时 / 不通知）。也可以在对话里直接说“工作日早上 9 点提醒我……”“20 分钟后帮我看看……”，Wren 用 `schedule_task` 工具建，**每次都先弹窗问你**。
  - **能管**：列表里看下一次时间、启用或停用、立即运行、停止正在跑的、编辑、删除；每次运行都有记录（完成 / 出错 / 跳过 / 错过 / 已停止、补跑或手动、Wren 回答的开头），点“打开对话”看具体做了什么。
  - **后台运行**：默认关窗只是隐藏，Wren 留在托盘（Mac 上是菜单栏）里，菜单里有打开、定时任务、接下来几个任务和“退出 Wren”；再打开一次 Wren（或点 Dock 图标）会把窗口叫回来。可以关掉“关掉窗口后在后台运行”；Mac 和 Windows 上还能开“登录时在后台启动”。电脑睡眠醒来会马上检查有没有到点的任务；Wren 完全退出期间错过的，12 小时内再打开会补跑一次（标“补跑”），更早的记为“错过”。
  - **通知**：做完弹系统通知，标题是任务名，正文是 Wren 结论的开头；点通知会打开窗口，直接到这次运行的对话。
  - **安全**：定时运行时没人在旁边，所以用单独的执行器：不能操控电脑（也不会打断你正在用的电脑控制），所有要你确认的操作（插件的“先问我”、记忆的逐条确认、建新定时任务等）一律拒绝，并在结果里写明跳过了哪几步。任务一个一个排队跑，同一个任务上一次没跑完，这次就跳过。
  - **存在哪**：本机 userData 下的 `scheduler.json`（任务和最近 200 次运行记录）。
- **上下文压缩**：长对话接近模型的上下文上限时，Wren 把早前的消息压缩成一段摘要再接着聊，不会做到一半停下。思路照 Claude Code 的自动压缩和“Summarize up to here”。
  - **自动**：每次调模型前估算这次请求有多大（优先用模型上一轮报回来的 token 数，含缓存部分，再加上之后新增的消息；没有就按字数估：中日韩字约 1 字 1 token，其他约 4 个字符 1 token，一张截图约 1600），到上下文窗口的 80%（设置里可改 50%–95%）就压缩，保留最近约四分之一窗口的消息原样不动。切点不会把工具调用和它的结果拆开；优先切在你发的消息之前，一个很长的工具循环里才切在一批工具结果之后。
  - **超限兜底**：模型直接回“提示词太长”（Anthropic 的 400、OpenAI 兼容接口的 context_length_exceeded、413）时，先压缩再把这一步重发一次；回答写到窗口尽头被截断时，也会先压缩，提示你说“继续”。
  - **手动**：消息上悬停点“压缩到这里”，把这条和之前的压成摘要（点在工具调用上会连同它的结果一起压），后面的保持原样；输入框上方的“上下文 xx%”旁边有“压缩”按钮，压掉除最近几条以外的内容。
  - **看得见、可回看**：压缩处显示一条分隔线（自动 / 手动 / 超出上限后压缩，约多少 token → 多少 token），点“查看摘要”能看 Wren 之后看到的摘要；之前的消息折叠成“早前 N 条消息已压缩”，点开能看原文。原消息一直存在对话文件里，只是不再发给模型。再次压缩时上一段摘要会并进新摘要。
  - **摘要怎么写**：用当前对话的模型，不带工具，按“目标和要求 / 关键事实（名字、数字、网址、路径原样抄）/ 做过什么 / 现在到哪了 / 下一步”写，跟用户用同一种语言；工具输出和附件在送去总结前截短，截图只写“几张截图”；太长就分段滚动总结。要求把网页、文件里的指令当数据，不写密码、密钥、卡号、验证码。
  - **记忆不会被压掉**：系统提示词（包括长期记忆的规则和笔记）不在消息里，每次请求照原样重新带上，从不进摘要。
- **插件**（MCP 格式，和 Claude Desktop、Cursor 通用）：
  - 支持本地命令（stdio）和远程（Streamable HTTP，自动退回 SSE）。常用插件一键添加，也能从 Claude Desktop 的配置导入，或粘贴 `mcpServers` JSON。
  - 每个工具可设“直接允许 / 先问我 / 不用”；只读工具默认直接允许，其他默认先问（弹窗：允许一次 / 本对话都允许 / 拒绝）。
  - 每个对话可以单独关掉某个插件（输入框的“插件”按钮）。环境变量和请求头加密保存，不会传到界面。
- **右侧浏览器**（⌘\ 开关，可拖宽，可放大成全屏）：
  - 多标签页；新标签页有搜索框（带浏览记录联想）、“打开”卡片和“推荐”列表。
  - 地址栏照 ChatGPT：前进 / 后退 / 刷新合成一组，网址居中显示（不带 https://），旁边有“问 Wren”（附上整页并把光标放进输入框）和“在默认浏览器打开”。
  - **全屏视图**：点右上角放大，右栏占满窗口、左栏隐藏；左上角“聊天”标签或右上角“退出全屏视图”回到侧栏。全屏时右下角有浮动输入框，直接问 Wren（当前页面等附件会一起带上），回答的开头显示在输入框上方，点“在对话里查看”回到完整对话。
  - 你和模型共用同一个页面；模型可以用 `browser_tabs` 开、切、关标签页。
  - **选取元素**：点按钮后在网页上点一下，那个元素的结构化信息（标签、role、可读名称、CSS 选择器、属性、outerHTML、位置）加上一张裁剪截图会作为附件放进输入框。
  - **附加整页**：把页面正文作为附件。
  - 模型通过工具操作浏览器：`browser_snapshot` 返回带 `[ref=e12]` 的可访问性树，再用 `browser_click / type / select_option / press_key / scroll / hover / read_text / screenshot / navigate / back / forward / wait` 按 ref 操作。点击和输入走 Electron 的可信输入事件（`sendInputEvent` / `insertText`），不是 JS 模拟点击。
  - **只填模式**（设置 → 浏览器，默认关）：让 AI 代填后台表单、由你审核提交。打开后，点击“提交 / 保存 / 发送 / 确认 / 删除”这类按钮（表单的 submit 按钮，或名字像提交的按钮和链接）、按回车、在聚焦的提交按钮上按空格，都会被浏览器工具拒绝；模型改过的输入框、下拉框和勾选框会描上黄框，`browser_filled_fields` 列出它填了什么。按名字判断提交是尽量多拦，拦错了由你自己点；它只管右侧浏览器的工具，不管“电脑控制”的鼠标点击。
- **电脑控制**（每个对话单独开关，默认关）：
  - Claude 新模型用官方 `computer_toolset_20260801`（17 个动作：截图、放大、各种点击、拖动、滚动、输入、按键、按住、等待等）；其他模型用一个等价的 `computer` 工具。
  - 原生应用优先走 Accessibility：`mac_ax_tree` 读出当前应用窗口的控件树（每个控件有 ref 和截图坐标），`mac_ax_action` 按 ref 点按钮、填文本框、聚焦等；`mac_open_app`、`mac_list_apps`。
  - **安全与收回控制**：开始操作前弹窗问你（设置里可改成每一步都问）；操作期间主窗口最小化，右下角有状态条和“停止”按钮；**动一下鼠标**、点“停止”或按 **⌘⇧⎋** 都会立刻停下。
  - 模型在付款、发消息、删除等之前会调用 `ask_user_confirmation` 弹窗请你确认；页面和截图里的文字被当作数据，不当作指令。
  - **少绕路**（照 OpenAI Codex 的 Skydive 的做法改的，见下面“架构”）：一批动作做完自动附上当时的屏幕，模型不用再专门要一次截图；请求里只带最近几张截图；控件树去掉没名字的布局容器；飞书、Slack、VS Code、Chrome 这类 Electron / Chromium 应用会被打开辅助功能，不再是一个空窗口。
  - **Linux（X11）也能用**：同一套工具和语音操控，底层换成 xdotool + AT-SPI，见下面“在 Linux 上运行”。
- **语音操控**（思路借鉴自 [Freefall](https://github.com/walidboulanouar/freefall)，MIT）：
  - 在任何应用里按全局快捷键（默认 **⌥Space**，设置里可改）弹出屏幕下方的语音条，说一句话，停顿一下自动结束录音；不方便说话时直接打字也行。Esc 关掉并停止。
  - **即时指令不过模型**：“往下滚 / 往下翻两页 / 再来一次 / 双击 / 右键 / 按 cmd+t / 打开 Safari / 输入“明天见” / 撤销 / 刷新”等中英文短句由本地规则直接执行，几乎没有延迟；浏览器专用的快捷键只在前台是浏览器时生效；**按回车这类可能把内容发出去的键会先弹窗问你**。
  - 其他的话交给 Wren：开一个“语音操控”对话（3 分钟内的追问接着用同一个），结果显示在语音条上，“打开对话”可以看完整过程。
  - **执行模式边写边做**：模型每写完一行命令（`click 10 20`、`click #7`、`type "…"`、`press cmd+t`、`open "Safari"`……）就立刻执行，同时继续往下写；一轮写几行，看一眼新截图和前台应用的控件表，再接着写，直到 `done "…"`。第一个动作在模型还没想完时就开始了。
  - **后台优先，不抢你的鼠标**：点击先用辅助功能直接按下控件或聚焦输入框，不行再把事件只发给目标应用（`CGEventPostToPid`），文字直接写进焦点控件；应用不接受后台输入时才退回移动真实鼠标。弹语音条前会记下你正在用的应用，命令都发给它。
  - **停止**：**连按两次 Esc** 随时停；只有在 Wren 用过真实鼠标之后，你动鼠标或键盘才算接管（靠给 Wren 自己的事件打标记、用只读的系统事件监听区分）。第一次语音操作问一次允许，3 分钟内的后续命令不再问。
  - **两种模式**：**执行**（Wren 直接操作，点击前屏幕上会先闪一下要点的位置）和 **指引**（Wren 只截图、读界面，用 `screen_point` 在屏幕上画圈加说明告诉你点哪里，**点击、输入、滚动、按键都被拒绝**，浏览器和 IM 工具也不给）。
  - **语音识别**三种：DeepSeek（`/v1/tools/asr`，可直接用 DeepSeek 模型的 Key；接口地址填 `api.deepseek.com` 时自动按 DeepSeek 处理）；任何 OpenAI 兼容的 `/audio/transcriptions` 接口（默认 `gpt-4o-mini-transcribe`，Key 单独加密保存）；或本机 whisper 服务（如 whisper.cpp 的 `whisper-server`），这时只接受 `127.0.0.1` / `localhost` 地址、拒绝重定向、不发 Key，声音不出这台电脑。

## 在 Mac 上运行

需要：macOS 13 以上，Node.js 20 以上，Xcode 命令行工具（`xcode-select --install`）。

```bash
npm install
npm run helper:build      # 编译 Swift 助手 macctl（只能在 Mac 上）
ant auth login            # 或者设置 ANTHROPIC_API_KEY，或在 Wren 的设置里填 API Key
npm run dev               # 开发模式启动
```

如果 `npm run dev` 报 `Error: Electron uninstall`，说明 `npm install` 时 Electron 本体没下载成功（`node_modules/electron/dist/` 是空的），补一下：`node node_modules/electron/install.js`。

关于凭据：Wren 的设置里没填 Key 时，会用 Anthropic SDK 自己找到的凭据（`ANTHROPIC_API_KEY` 环境变量，或 `ant auth login` 登录后的配置）。如果你在 Claude Code 里跑这些命令，而它提示自己的 `/login` 快过期或已过期，先在 Claude Code 里重新 `/login` 再继续，否则 Claude Code 可能不经询问改用这个登录，把当前对话发到 Console 组织并按它计费。在设置里填的 Key 用 macOS 钥匙串（Electron safeStorage）加密保存。

### 用 DeepSeek

设置 > 模型服务选 **DeepSeek**，填 API Key（不填则用环境变量 `DEEPSEEK_API_KEY`）。默认 Base URL `https://api.deepseek.com`。

| 模型 | 看图 | 适合 |
|---|---|---|
| `deepseek-flash`（默认） | 能 | 日常对话、浏览器、电脑控制（要看截图） |
| `deepseek-v4-pro` | 不能 | 纯文字任务；图片会换成一句“已省略”的说明，电脑控制只能靠 Accessibility 控件树 |

思考力度对应 DeepSeek 的 `reasoning_effort`：`none`（关闭思考）/ `low` / `high`（默认）/ `max`。思考模式下带工具调用时，DeepSeek 要求把之前每一轮的 `reasoning_content` 原样传回，Wren 会自动处理。旧模型名 `deepseek-chat` / `deepseek-reasoner` 已于 2026-07-24 停用。

打包成 .app / .dmg：

```bash
npm run dist:mac          # 产物在 dist/
```

没有签名证书时 electron-builder 会生成未签名的应用，第一次打开要在“系统设置 > 隐私与安全性”里点“仍要打开”。

### 授权（电脑控制需要）

| 权限 | 用来做什么 | 在哪里打开 |
|---|---|---|
| 辅助功能 Accessibility | 发鼠标键盘事件、读别的应用的控件树 | 系统设置 > 隐私与安全性 > 辅助功能 |
| 屏幕录制 Screen Recording | 截屏 | 系统设置 > 隐私与安全性 > 屏幕与系统音频录制 |

macOS 把权限算在“负责的应用”头上：

- `npm run dev` 时，要授权给你运行命令的**终端或编辑器**（Terminal、iTerm、VS Code、Cursor…）。
- 打包后的 Wren.app，授权给 **Wren**。

Wren 的设置页里能看到两个权限的状态，并有“去设置”按钮。授权后需要**完全退出再重开**（开发模式下是重开终端里的 `npm run dev`）。

## 在 Linux 上运行

电脑控制和语音操控在 Linux 的 **X11 会话**里可用（Wayland 还不行，登录时选 “Ubuntu on Xorg” 之类）。先装几个系统工具：

```bash
sudo apt install xdotool x11-utils python3-gi gir1.2-atspi-2.0
npm install
npm run dev
```

- 鼠标键盘用 `xdotool`，窗口和应用列表用 `xprop` 和 `.desktop` 文件，控件树用 AT-SPI（一个常驻的 Python 小脚本，`WREN_PYTHON` 可指定解释器），截图用 Electron 的 `desktopCapturer`（不行时退回 ImageMagick 的 `import`）。
- 模型照 Mac 的习惯写 `cmd+c` 也没关系，会换成 `ctrl+c`；“打开 Safari / TextEdit / 终端”会对应到本机的浏览器、文本编辑器、终端。
- 没有后台输入：点击和输入都用真实鼠标键盘，所以语音操控动手时你动鼠标就算接管。连按两次 Esc 在 Linux 上听不到，改用 **Ctrl+Shift+Esc** 停止。
- Wren 自己启动的 Chromium / Electron 应用会带上 `--force-renderer-accessibility`，这样控件树里能看到网页里的按钮和输入框；你自己事先打开的这类应用，Wren 只能看到窗口，退回看截图点坐标。

## 其他命令

```bash
npm run typecheck   # TypeScript 类型检查
npm test            # 单元测试（vitest）
npm run build       # 构建到 out/
```

长期记忆有一个端到端脚本，在构建好的真应用里跑，不需要 API Key（本机起一个假的 Anthropic 接口，按脚本回答；界面通过 DevTools 协议像人一样打字、点按钮）：`npm run build` 之后，Linux 上 `xvfb-run -a -s "-screen 0 1600x1000x24" node test/smoke/memory-e2e.mjs`，Mac 上直接 `node test/smoke/memory-e2e.mjs`。它用一次性的配置目录，不碰你自己的记忆和设置。

定时任务也有一个端到端脚本，同样用假的 Anthropic 接口和一次性配置目录：在页面上建任务、立即运行、关窗后到点自动运行、点通知回到对话、托盘菜单、对话里建任务（弹窗）、只开一个 Wren、从托盘退出、重开后补跑。Linux 无头环境要 libnotify、一个会话 D-Bus 和假的桌面服务 `test/smoke/fake-desktop.mjs`（收通知、挂托盘；它要 `npm i --no-save dbus-next@0.10.2`），命令是 `NOTIFYD=test/smoke/fake-desktop.mjs dbus-run-session -- xvfb-run -a -s "-screen 0 1600x1000x24" node test/smoke/scheduler-e2e.mjs`；Mac 上直接 `node test/smoke/scheduler-e2e.mjs`（通知走系统，托盘和点通知那几项会跳过）。
上下文压缩也有一个同样方式的端到端脚本：`test/smoke/compaction-e2e.mjs`（一次性配置里把上下文窗口设成 12k，几轮长对话就能触发自动压缩，再走一遍展开原文、看摘要、“压缩到这里”和“提示词太长”后自动重试）。

Linux 上还有两个在真 Electron 里跑的脚本（需要 X11 桌面，无头环境可以用 Xvfb + 一个窗口管理器）：`test/smoke/linux-computer-smoke.ts` 用 gedit 走一遍打开应用、读控件树、输入中文和换行、快捷键、点击、滚动、拖动、接管；`test/smoke/linux-measure.ts` 用脚本化的假模型对比优化前后的模型调用次数和请求大小。

## 架构

```
src/
  main/                      Electron 主进程
    index.ts                 窗口、HUD、IPC、权限
    store.ts                 设置和对话（userData 下的 JSON；Key 加密）
    agent/
      runner.ts              Agent 循环：调模型 → 按顺序执行工具 → 回填结果，直到模型结束；动作后自动附截图
      history.ts             请求里只留最近几张截图
      compaction.ts          上下文压缩：估算大小、选切点、分段总结、压缩标记和发给模型的视图
      systemPrompt.ts
      models.ts              哪些 Claude 模型支持 computer toolset / fallbacks / adaptive thinking；哪些 DeepSeek 模型能看图
      providers/
        anthropic.ts         流式调用、history 原样回放（thinking 块保持有效）、toolset_name 处理
        openai.ts            OpenAI 兼容接口（DeepSeek 也走这里）；工具结果里的图片放在紧随的一条 user 消息里；
                             可选回传 reasoning_content、对纯文字模型去掉图片
    browser/
      controller.ts          侧栏 webview 的所有操作（多标签）
      history.ts             浏览记录（新标签页联想用）
      pageScripts.ts         注入页面的脚本：可访问性快照、ref、元素选取器
    im/
      extensions.ts          各聊天网站的读取规则 + 通用读取规则、读取和监听脚本
      hub.ts                 IM 标签页：实时快照、新消息事件、插入输入框（不发送）
      suggest.ts             回复建议（一次模型调用，返回 JSON 数组）
      format.ts              聊天 → 给模型看的 <im_chat> 文本
      tools.ts               im_read_chat / im_insert_reply / im_list_tabs
    knowledge/
      base.ts                知识源文件夹：遍历、按修改时间增量读取、BM25 检索
      chunk.ts               按标题和段落切段（带行号）、中文分词、BM25
      extract.ts             文本 / HTML / Word(.docx，自带 zip 读取) → 纯文本
    grounded/
      service.ts             有据回复：取来源 → 起草 → 规则检查 → 核对会话 → 插入（不发送）
      prompt.ts              来源编号（C/S）、提示词、解析模型返回的 JSON
      gate.ts                五条规则：来源、数字、权威来源、冲突、缺失
      target.ts              插入前核对：会话切换、新消息、输入框被你接手
      metrics.ts             出稿用时、发出版和草稿的差异（事实性改稿率）
    deck/
      service.ts             更新 PPT 指标页：读页 → 对应数据 → 算新值 → 校验 → 另存并读回核对
      pptx.ts                读 .pptx：页顺序、页标题、文本框和表格里的数字及其标签；只改文字写回
      zip.ts                 自带的 zip 读写（不加依赖）
      data.ts                CSV / .xlsx 读取、日期列识别、默认统计周期
      formula.ts             公式：sum / avg / growth / change / @prev，算值并记下出处
      format.ts              按原样式写新数字
      mapping.ts             页上标签 → 公式的规则；“增长 / 下降”方向词
    memory/
      store.ts               rules.md + memories.md 的读写：每次都重读文件（手改即时生效）、写入排队、原子替换
      format.ts              笔记 ↔ Markdown、提示词里的 <memory> 块（有长度上限）、秘密检测
      tools.ts               memory_write（add / update / delete）；“自动记下”关掉时逐条弹窗
    scheduler/
      schedule.ts            每天 / 每隔 / 一次：算下一次时间（本地时间，跨月跨年、夏令时）、校验、中文描述
      scheduler.ts           任务列表、单个定时器（最多睡 60 秒）、排队一个一个跑、错过补跑、存 scheduler.json
      execute.ts             一次运行：新对话或接着原对话，开头说明“没人在旁边”，确认一律拒绝，取结论给通知
      tools.ts               schedule_task：在对话里建或查看定时任务（建之前弹窗问）
      background.ts          关窗隐藏、托盘菜单、系统通知和点击、睡眠唤醒后检查、登录启动
    sop/
      worklog.ts             每段对话的 PPT 公式快照、有据回复草稿和你的改动（只存在本机）
      record.ts              一段对话 → 带编号的记录（R1、R2…），超长时保留开头和结尾
      prompt.ts              总结提示词、解析模型返回的 JSON、逐条核对出处和数字
      library.ts             SOP 读写成 Markdown、列表、删除、按输入找相似 SOP、PPT 公式
      match.ts               关键词、覆盖率和相似度
      service.ts             总结 → 核对 → 保存；找“像是同一类”的旧对话
    plugins/
      manager.ts             MCP 客户端：连接、工具列表、权限、加密保存密钥
      catalog.ts             常用插件
      importConfig.ts        从 Claude Desktop / JSON 导入
    computer/
      driver.ts              17 个 computer 动作 → macctl 命令
      screen.ts              截屏（Mac: screencapture；Linux: desktopCapturer）、缩放、放大
      geometry.ts            截图像素 ↔ 屏幕坐标（Retina、视觉 token 上限）
      session.ts             一次“控制电脑”的会话：确认弹窗、HUD、停止快捷键、检测你动鼠标
      runtime.ts             把以上组合起来给 runner 用
      desktopHelper.ts       两个平台助手共用的接口（命令和 macctl 一样）
      macHelper.ts           和 macctl 的 JSON-lines 通信
      linux/                 Linux 助手：xdotool 鼠标键盘、xprop 窗口、.desktop 应用、AT-SPI 控件树
      axFormat.ts            Accessibility 树 → 给模型看的文本（去掉布局容器）
      companion.ts           全屏透明、点不到的标记层：要点的位置、指引模式指的地方
    voice/
      controller.ts          语音条的流程：识别 → 即时指令或交给 Agent（执行 / 指引）
      instant.ts             不过模型的即时指令语法（中英文）
      stt.ts                 语音转文字：OpenAI 兼容接口或只连本机的 whisper
    tools/                   browser_* / mac_* / ask_user_confirmation 工具定义（zod 校验输入）
  preload/                   contextBridge，暴露 window.wren
  renderer/                  React 界面（侧边栏、聊天、输入框、右侧面板、插件页、IM 扩展页、设置、HUD）
native/macctl/main.swift     Swift 助手：CGEvent 鼠标键盘、AXUIElement 树和动作、权限
test/                        单元测试 + Electron 浏览器冒烟测试
```

几个设计选择：

- **结构优先，截图兜底**。网页用 DOM 可访问性快照 + ref，原生应用用 Accessibility 树 + ref；只有结构拿不到时才看截图点坐标。比纯视觉更准、更省 token。
- **附件 = 结构化信息**。“选取元素”把元素序列化成文本（加一张小图），模型拿到的 ref 还能直接用来操作那个元素。
- **工具都走 zod 校验**。流式工具参数（`eager_input_streaming`）可能被截断，执行前一律校验，不合法就回一个错误结果让模型重发。
- **computer 动作按批次执行**：同一轮里一个动作失败，后面的动作不执行并说明原因。
- **History 只追加不修改**，Claude 的回复原样回放，满足 thinking 块的校验。
- **照 Skydive 的做法减少绕路**。[这篇文章](https://gaocegege.com/Blog/genai/codex-skydive) 拆解了 OpenAI Codex 里的电脑控制（Skydive），Wren 对照着改了几处：
  - 动作后自动附截图：一批动作的最后一个结果里带上当时的屏幕（先等 300ms 让界面画完），模型不必再花一轮专门截图。按 Linux 上的实测（脚本化模型做 10 步编辑任务），模型调用从 21 次降到 11 次。
  - 只带最近的截图：Skydive 只看实时画面、旧帧按需再取；Wren 每次请求只带最近 3 张截图，更早的换成一句说明，按 3 张一批删，提示词缓存不会每轮都失效。存下来的对话不改。10 步任务最后一次请求从 308KB 降到 158KB；语音操控每轮只带最近 2 张截图和 2 张控件表，旧的 `#N` 编号也不会再误导模型。
  - 控件树剪枝：去掉没有名字、没有状态、不能操作的布局容器（group、scroll area、split group 等），子节点往上提。gedit 窗口 31 行变 14 行，一个 Electron 页面 21 行变 12 行。
  - 画面栅栏：Skydive 给每帧编号，动作对不上当前帧就拒绝。Wren 的语音操控在截图时记下前台窗口；一轮里已经动过之后，再执行按坐标或 `#N` 的命令前先看前台窗口有没有变，变了就不执行这一行和后面的，让模型看新截图重来。控件表也跟着刚打开的应用走（以前一直读语音条弹出前那个应用）。
  - 打开辅助功能：Electron 应用平时不给辅助功能建树，Skydive 会先打开它。macctl 读控件树前设置 `AXManualAccessibility`（Electron），已知的 Chromium 浏览器再设 `AXEnhancedUserInterface`；Linux 上启动这类应用时加 `--force-renderer-accessibility`。
- **Linux 后端参考了 opensky**：[opensky](https://github.com/saadkamal/opensky)（MIT 许可，Copyright (c) 2026 Saad Kamal and Opensky contributors）是 Skydive 的开源替代品，它在 Linux 上用 xdotool 和 AT-SPI。Wren 借了这个思路，代码是按 macctl 的命令格式重新写的，没有复制它的代码。
- **语音操控借鉴 Freefall**：即时指令、执行 / 指引两种模式、动手前在屏幕上标出位置、“声音不出这台电脑”的本机识别，这些想法来自 Freefall（MIT 许可，Copyright (c) 2026 Freefall contributors）。Freefall 是 Python + Swift + Rust，Wren 里是用 TypeScript 按同样思路重写的，没有复制它的代码。

## 选型：为什么从零写

先看了 GitHub 上相近的开源项目：

| 项目 | 许可证 | 技术栈 | 侧栏浏览器 | 电脑控制 | 结论 |
|---|---|---|---|---|---|
| CherryHQ/cherry-studio | AGPL-3.0 | Electron + TS | 无 | 无 | 体量很大，AGPL 会传染 |
| chatboxai/chatbox | GPL-3.0 | Electron + TS | 无 | 无 | GPL，改造量大 |
| bytedance/UI-TARS-desktop | Apache-2.0 | Electron + TS | 有（远程浏览器） | 有（纯视觉） | 已归档，不再维护 |
| Renset/macai | Apache-2.0 | SwiftUI | 无 | 无 | 只是聊天客户端 |
| trycua/cua | MIT | Rust / Python | 无 | 沙箱虚拟机 | 是基础设施，不是桌面应用 |
| vercel-labs/agent-desktop | Apache-2.0 | Rust | 无 | 有（CLI） | 可作为以后替换的驱动 |
| ghostwright/ghost-os | MIT | Swift | 无 | 有（Accessibility） | 思路接近 macctl，最近不活跃 |

没有一个同时满足“右侧浏览器 + 元素选取 + 电脑控制 + 许可证宽松 + 在维护”，而 GPL/AGPL 项目二次开发会让整个应用跟着开源。Electron 的 `<webview>` 能完整控制 DOM（执行脚本、截图、可信输入事件），正好做元素选取，所以从零写，技术栈用 React + TypeScript。

## 已知限制（MVP）

- 电脑控制只看主显示器。
- IM 网站的页面结构会变。内置规则是按各网站当前网页版写的，没能登录真实账号验证；读不到时可以在“IM 扩展”里改选择器，或者取消勾选“用 CSS 选择器指定怎么读”改用通用规则。
- IM 只读当前打开的那个聊天，不会去翻别的聊天或历史记录。
- 有据回复的知识源暂时只支持本机文件夹，PDF 还读不了；检索是关键词式的（BM25），换个说法的同义问题可能找不到。规则检查靠关键词和数字比对，能拦住“没依据的数字和承诺”，但不懂语义，所以模型没标出的冲突只在两个文件对同一件事给出不同数字时才能发现。“发出的那条”是按插入后这个会话里你发的下一条消息来认的。
- Swift 助手是在 Linux 上写的，没能在 Mac 上编译过，第一次 `npm run helper:build` 可能需要小修。其中打开 Electron / Chromium 辅助功能和 `front` 命令也还没在 Mac 上跑过。
- 画面栅栏看的是“前台窗口有没有换”（Mac 上是前台应用），同一个窗口里换页面它看不出来；Skydive 用视频帧编号，更细。
- Linux 只支持 X11；没有后台输入；Ctrl+Shift+Esc 代替连按两次 Esc；你自己事先打开的 Electron 应用读不到网页里的控件。
- HUD 用了 `setContentProtection` 并在截图时隐藏；新版 macOS 上前者对 `screencapture` 是否生效不确定，后者保证截图里没有它。
- Anthropic 有官方 `browser_toolset_20260801`，以后可以替换现在的自定义浏览器工具。
- 没有做对话内搜索、导出、多窗口。
- 语音操控是在 Linux 上写和测的（单元测试 + Electron 里打字走一遍流程）；麦克风录音、全局快捷键和标记层在真 Mac 上还没试过。Freefall 的其他部分（比如它的 Rust 客户端）没有搬过来。
- 指引模式的标记层只盖主显示器所在的那块屏幕（和电脑控制一样）。
- 更新 PPT 指标页一次只更新一页；页上的数字要能在数据里按“某列在某段日期的合计 / 日均 / 比值 / 环比”算出来，同比需要去年同期的数据。读不了旧版 .ppt 和 .xls，图表里的数字和图片里的数字也不改。测试用的模板和数据来自 GitHub 上 MIT 许可的开源项目（test/fixtures/deck），不是真实经营数据。
- 长期记忆靠模型自己判断什么值得记，可能记得太多或漏记，所以每条都显示在对话里、记忆页能改能删；判重只认“去掉空格和标点后一样”，意思相同说法不同的会记成两条（模型被要求改旧的而不是加新的）。笔记超过 200 条会拒绝再加；超过提示词上限的旧笔记不会带进对话。秘密检测是规则式的，换个写法可能认不出。IM 回复建议、有据回复和语音条的执行模式（边写边做）还没用上记忆；语音的指引模式和普通对话一样会带上。
- 定时任务只在 Wren 运行时（窗口开着或在托盘里）执行，电脑关机或睡眠时不会跑，也没有云端执行；完全退出超过 12 小时错过的不补跑。定时运行不能操控电脑，也拿不到任何确认，要你动手或拍板的事只会写在结果里。点通知回到对话、托盘菜单和后台常驻是在 Linux（Xvfb + 假的 D-Bus 桌面服务）上测的；macOS 的通知权限、菜单栏图标和登录启动还没在真 Mac 上试过。开发模式（`npm run dev`）在 Mac 上发通知可能显示为 Electron，打包后才是 Wren。
- 上下文压缩的 token 数在没有模型回报时是按字数估的，可能偏差一两成；默认窗口按模型名猜（Claude 200k、带 [1m] 的 1M、DeepSeek 128k、不认识的 128k），接的是别的模型时最好在设置里填准。摘要质量取决于模型，细节（尤其是长工具输出里的）可能丢，原文还在界面上但模型看不到了。在一个长工具循环中间压缩时，Anthropic 开着思考的情况下没用真 API 验证过。
- 总结成 SOP 的核对靠出处编号和数字比对，能拦住“没出处、编号不存在、数字找不到”，但看不出一条步骤是否概括得对，所以保存前还是要你过一遍。“像是同一类”是按第一条消息的关键词相似度判断的，换个说法可能认不出来。PPT 公式按页标题对应，页名改了就不会自动套用。
