package otp

import (
	"html"
	"net/url"
	"regexp"
	"strconv"
	"strings"
	"unicode"
	"unicode/utf8"

	xhtml "golang.org/x/net/html"
)

var (
	reHTMLComment   = regexp.MustCompile(`(?s)<!--.*?-->`)
	reEndIfResidue  = regexp.MustCompile(`(?i)<!\[endif\]-->`)
	reScriptBlock   = regexp.MustCompile(`(?is)<script\b[^>]*>.*?</script>`)
	reStyleBlock    = regexp.MustCompile(`(?is)<style\b[^>]*>.*?</style>`)
	reSVGBlock      = regexp.MustCompile(`(?is)<svg\b[^>]*>.*?</svg>`)
	reNoscriptBlock = regexp.MustCompile(`(?is)<noscript\b[^>]*>.*?</noscript>`)
	reTitleBlock    = regexp.MustCompile(`(?is)<title\b[^>]*>.*?</title>`)
	reDataURIAttr   = regexp.MustCompile(`(?is)\b(?:src|href|poster)\s*=\s*["']data:[^"']{128,}["']`)
	// 仅剥离真正不可见的隐藏元素：不剥离 mso-hide:all（现代非 Outlook 客户端的主验证码块恰恰带此样式），且要求 CSS 属性名前具备词边界避免误中 --tw-bg-opacity:0
	reHiddenSpanDiv  = regexp.MustCompile(`(?is)<(?:span|div|p|td)\b[^>]*\bstyle\s*=\s*["'][^"']*(?:^|[;\s"'])(?:display\s*:\s*none|visibility\s*:\s*hidden|opacity\s*:\s*0(?:\D|$)|max-height\s*:\s*0(?:px)?(?:\D|$)|font-size\s*:\s*0(?:px)?(?:\D|$))[^"']*["'][^>]*>[^<]*</(?:span|div|p|td)>`)
	reLineBreakTags  = regexp.MustCompile(`(?i)<\s*(?:br\s*/?|/\s*(?:p|div|tr|li|blockquote|h[1-6]|section|article|header|footer|table))\s*>`)
	reTableCellClose = regexp.MustCompile(`(?i)<\s*/\s*(?:td|th)\s*>`)
	reHTMLTags       = regexp.MustCompile(`(?s)<[^>]+>`)
	reHorizSpaces    = regexp.MustCompile(`[^\S\n]+`)
	reMultiNewlines  = regexp.MustCompile(`\n{3,}`)

	reAngleURLs   = regexp.MustCompile(`(?i)<https?://[A-Za-z0-9\-._~:/?#\[\]@!$&'()*+,;=%\r\n\t ]+>`)
	reURLs        = regexp.MustCompile(`(?i)https?://[^\s"'<>]+`)
	reEmails      = regexp.MustCompile(`[a-zA-Z0-9._%+\-]+@[a-zA-Z0-9.\-]+\.[a-zA-Z]{2,}`)
	reHexColor    = regexp.MustCompile(`#[0-9a-fA-F]{3,8}\b`)
	reFullDate    = regexp.MustCompile(`\b20\d{2}[-/.年]\d{1,2}[-/.月]\d{1,2}日?`)
	reClockTime   = regexp.MustCompile(`\b\d{1,2}:\d{2}(:\d{2})?\b`)
	reSpaces      = regexp.MustCompile(`\s+`)
	reCSSRuleHint = regexp.MustCompile(`(?s)[a-zA-Z0-9_.\-#*]+\s*\{[^{}]{3,260}:[^{}]{1,260}\}`)

	// 过滤美国/加拿大页脚地址邮编（如 Mountain View, CA 94043 / Cupertino, CA 95014）及常见英文街道门牌号
	reUSStateZip  = regexp.MustCompile(`\b(?:AL|AK|AZ|AR|CA|CO|CT|DE|FL|GA|HI|ID|IL|IN|IA|KS|KY|LA|ME|MD|MA|MI|MN|MS|MO|MT|NE|NV|NH|NJ|NM|NY|NC|ND|OH|OK|OR|PA|RI|SC|SD|TN|TX|UT|VT|VA|WA|WV|WI|WY|DC|ON|BC|QC)\s+\d{5}(?:-\d{4})?\b`)
	reStreetAddr  = regexp.MustCompile(`(?i)\b\d{3,5}\s+[A-Z][a-zA-Z]+\s+(?:Parkway|Pkwy|Street|St|Avenue|Ave|Road|Rd|Boulevard|Blvd|Way|Drive|Dr|Lane|Ln|Suite|Ste)\b`)
	reCopyrightLn = regexp.MustCompile(`(?i)(?:©|Copyright\s*\(c\)|All\s+rights\s+reserved)[^\n]{0,200}`)

	// Google 专属 G-123456 格式，返回后面的 6 位纯数字方便直接粘贴至输入框
	reGooglePrefixed = regexp.MustCompile(`\b[Gg]-(\d{6})\b`)

	// 中日韩（简体/繁体/日文/韩文）通用验证码与动态口令词表，统一供直连规则、关键词门控与窗口锚点复用
	cjkOTPCodeTerms = `验证码|校验码|动态码|确认码|安全码|认证码|授权码|验证代码|校验代码|登录代码|安全代码|确认代码|认证代码|授权代码|临时代码|一次性代码|设置代码|绑定代码|重置代码|恢复代码|注册代码|设备代码|双重验证代码|两步验证代码|两步验证码|双重验证码|二次验证码|动态口令|安全口令|登录口令|验证口令|确认口令|一次性口令|交易口令|口令码|一次性密码|动态密码|单次密码|单次验证码|通行码|激活码|设置码|绑定码|重置码|恢复码|pin\s*码|` +
		`驗證碼|校驗碼|動態碼|確認碼|安全碼|認證碼|授權碼|驗證代碼|校驗代碼|登入代碼|登錄代碼|安全代碼|確認代碼|認證代碼|授權代碼|臨時代碼|一次性代碼|設置代碼|設定代碼|綁定代碼|重設代碼|重置代碼|恢復代碼|註冊代碼|設備代碼|裝置代碼|雙重驗證代碼|兩步驗證代碼|兩步驗證碼|雙重驗證碼|二次驗證碼|動態口令|安全口令|登入口令|登錄口令|驗證口令|確認口令|一次性口令|交易口令|口令碼|一次性密碼|動態密碼|單次密碼|單次驗證碼|通行碼|啟動碼|啟用碼|設置碼|設定碼|綁定碼|重設碼|重置碼|恢復碼|pin\s*碼|` +
		`認証コード|確認コード|セキュリティコード|ワンタイムパスワード|ワンタイムコード|ログインコード|パスコード|認証番号|確認番号|` +
		`인증\s*번호|인증\s*코드|확인\s*코드|보안\s*코드|일회용\s*비밀번호|일회용\s*코드|로그인\s*코드`

	// 常见海外多语种（法/西/葡/德/俄）验证码核心词表
	intlOTPCodeTerms = `code\s+de\s+(?:vérification|verification|sécurité|securite|confirmation|connexion)|` +
		`código\s+de\s+(?:verificación|verificacion|seguridad|confirmación|confirmacao|verificação|acesso)|` +
		`bestätigungscode|sicherheitscode|verifizierungscode|anmeldecode|` +
		`код\s+(?:подтверждения|безопасности|проверки|доступа|авторизации)|одноразовый\s+код`

	// 英文验证码修饰词白名单（覆盖 GitHub launch code、2FA setup code、PIN、magic/dynamic 等表述）
	enOTPCodeModifiers = `verification|verify|security|confirmation|confirm|login|log-in|sign-in|signin|sign-up|signup|registration|launch|setup|set-up|activation|access|auth|authentication|one-time|single-use|temporary|two-factor|2fa|mfa|reset|recovery|device|pairing|magic|dynamic|transaction|withdrawal`

	directTokenExpr = `\b(?:[A-Za-z0-9][ \t]+){4,7}[A-Za-z0-9]\b|(?:\d[ \t]+){3,7}\d\b|\d{3}[ \t]+\d{3}|\d{4}[ \t]+\d{4}|\d{2}[ \t]+\d{2}[ \t]+\d{2}|[A-Za-z0-9]{3,4}-[A-Za-z0-9]{3,4}|[0-9]{4,8}|[A-Za-z0-9]{5,8}`

	// 第一梯队：带显式系动词/冒号引导或明确前后置句式的强上下文直连匹配（高置信度，不被无引导词标题干扰）
	reExplicitDirectPatterns = []*regexp.Regexp{
		regexp.MustCompile(`(?i)(?:` + cjkOTPCodeTerms + `|` + intlOTPCodeTerms + `)\s*(?:[为為是;；:：]+|は|는|은|is|=)\s*[\[【(（「『"']?\s*(` + directTokenExpr + `|[A-Za-z0-9]{2,4}-[A-Za-z0-9]{2,4})\s*[\]】)）」』"']?`),
		regexp.MustCompile(`(?i)(?:` + enOTPCodeModifiers + `)\s+(?:code|passcode|password|pin)\s*(?:is|:|=)\s*["'\[\(「『]?\s*(` + directTokenExpr + `)`),
		regexp.MustCompile(`(?i)\b(?:your|here(?:'s|\s+is)\s+your)\s+(?:[A-Za-z0-9._-]+\s+){0,3}(?:code|passcode|pin)\s*(?:is|:|=)\s*["'\[\(「『]?\s*(` + directTokenExpr + `)`),
		regexp.MustCompile(`(?i)(?:您的|你的|本次|此次)[A-Za-z0-9\p{Han} _-]{0,14}?(?:代码|代碼|口令)\s*(?:[为為是;；:：]+|=)\s*[\[【(（「『"']?\s*(` + directTokenExpr + `)\s*[\]】)）」』"']?`),
		regexp.MustCompile(`(?i)\b(?:use|enter|entering|input|paste|type)\s+(?:(?:the|this|your|following)\s+)?(?:code|passcode|pin)\s*(?:is|:|：|=)?\s*["'\[\(「『]?\s*(` + directTokenExpr + `)`),
		regexp.MustCompile(`(?i)\b(?:code|passcode|otp|pin)(?:\s+below)?\s*(?:is|:|：|=)\s*["'\[\(「『]?\s*(` + directTokenExpr + `)`),
		regexp.MustCompile(`(?i)((?:\d[ \t]+){3,7}\d|\d{3}[ \t]+\d{3}|[A-Za-z0-9]{3,4}-[A-Za-z0-9]{3,4}|[0-9]{4,8}|[A-Za-z0-9]{5,8})\s+is\s+your\b[^.!\n]{0,45}\b(?:code|otp|passcode|pin)\b`),
		regexp.MustCompile(`(?i)((?:\d[ \t]+){3,7}\d|\d{3}[ \t]+\d{3}|[A-Za-z0-9]{3,4}-[A-Za-z0-9]{3,4}|[0-9]{4,8}|[A-Za-z0-9]{5,8})\s*(?:是您的|为您的|為您的|是你的|为你的|為你的)[^。！\n]{0,20}(?:验证码|驗證碼|校验码|校驗碼|动态码|動態碼|确认码|確認碼|安全码|安全碼|认证码|認證碼|授权码|授權碼|代码|代碼|口令|密码|密碼)`),
	}

	// 第二梯队：紧邻但省略了“是/为/:”的紧凑句式（仅在所有显式引导均未命中时尝试，且严守词边界与称呼排除）
	reLooseDirectPatterns = []*regexp.Regexp{
		regexp.MustCompile(`(?i)(?:` + cjkOTPCodeTerms + `|` + intlOTPCodeTerms + `)\s*[\[【(（「『"']\s*([0-9]{4,8}|[A-Za-z0-9]{5,8}|[A-Za-z0-9]{2,4}-[A-Za-z0-9]{2,4})\s*[\]】)）」』"']`),
		regexp.MustCompile(`(?i)(?:` + enOTPCodeModifiers + `)\s+(?:code|passcode|password|pin)\s+["'\[\(「『]?([0-9]{4,8}|[A-Za-z0-9]{5,8}|[A-Za-z0-9]{3,4}-[A-Za-z0-9]{3,4})`),
	}

	reKeywordsGate = regexp.MustCompile(`(?i)(` + cjkOTPCodeTerms + `|` + intlOTPCodeTerms + `|(?:` + enOTPCodeModifiers + `)\s*(?:code|passcode|password|pin)\b|\bpin\s*code\b|\b2fa\s*(?:设置|設置|設定)?(?:代码|代碼|码|碼)|(?:您的|你的|本次|此次)[A-Za-z0-9\p{Han} _-]{0,14}?(?:代码|代碼|口令)|\b(?:your|here(?:'s|\s+is)\s+your)\s+(?:[A-Za-z0-9._-]+\s+){0,3}(?:code|passcode|pin)\b|(?:输入|輸入|填入|粘贴|貼上)(?:以下|下方|此|该|該)?(?:验证|驗證|安全|确认|確認|登录|登錄|登入|设置|設置|設定)?(?:代码|代碼|口令)|\b(?:use|enter|entering|input|paste|type)\s+(?:(?:the|this|your|following)\s+)?(?:code|passcode|pin)\b|passcode|\botp\b|your\s+code\s+is)`)

	reAnchorLoc         = regexp.MustCompile(`(?i)(` + cjkOTPCodeTerms + `|` + intlOTPCodeTerms + `|该代码|此代码|該代碼|此代碼|该口令|此口令|(?:` + enOTPCodeModifiers + `)\s*(?:code|pin)|verification|security|confirmation|passcode|\botp\b|\b2fa\b|\bpin\b|\bcode\b)`)
	reExplicitFollow    = regexp.MustCompile(`^\s*(?:[为為是;；:：]+|は|는|은|is\b|=)`)
	reSpacedDigitsCand  = regexp.MustCompile(`\b(?:\d[ \t]+){3,7}\d\b`)
	reGroupedDigitsCand = regexp.MustCompile(`\b(?:\d{3}[ \t]+\d{3}|\d{4}[ \t]+\d{4}|\d{2}[ \t]+\d{2}[ \t]+\d{2})\b`)
	reSpacedAlnumCand   = regexp.MustCompile(`\b(?:[A-Za-z0-9][ \t]+){4,7}[A-Za-z0-9]\b`)
	reHyphenCand        = regexp.MustCompile(`\b([A-Za-z0-9]{3,4}-[A-Za-z0-9]{3,4})\b`)
	reSpacedLeadCell    = regexp.MustCompile(`\b[A-Za-z0-9][ \t]+$`)
	reSpacedTailCell    = regexp.MustCompile(`^[ \t]+([A-Za-z0-9])\b(.*)$`)
	reEnglishNextWord   = regexp.MustCompile(`^[ \t]+[A-Za-z]{2,}\b`)
	reDigitsCand        = regexp.MustCompile(`\b(\d{4,8})\b`)
	reAlphaCand         = regexp.MustCompile(`\b([A-Za-z0-9]{5,8})\b`)
	reStaticImageEmail  = regexp.MustCompile(`(?i)\.(?:png|jpe?g|gif|webp|svg|ico|bmp|avif)$`)
	reInlineNumUnit     = regexp.MustCompile(`(?i)^\d+(?:px|pt|pc|cm|mm|in|em|rem|vh|vw|vmin|vmax|ch|ex|fr|deg|rad|turn|ms|sec|secs|second|seconds|min|mins|minute|minutes|hr|hrs|hour|hours|day|days|wk|wks|week|weeks|mo|mos|month|months|yr|yrs|year|years|kb|mb|gb|tb|pb|kib|mib|gib|bps|kbps|mbps|gbps|hz|khz|mhz|ghz|fps|dpi|ppi|st|nd|rd|th|fa)$`)
	reTitleWordDigits   = regexp.MustCompile(`^[A-Z][a-z]{2,}\d+[a-z]?$`)
	reLowerWordDigits   = regexp.MustCompile(`^[a-z]{4,}\d+$`)

	nonOTPTokenBlacklist = map[string]bool{
		"oauth1": true, "oauth2": true, "webauthn": true,
		"base32": true, "base58": true, "base64": true,
		"sha128": true, "sha224": true, "sha256": true, "sha384": true, "sha512": true,
		"crc32": true, "pbkdf2": true, "argon2": true,
		"http1": true, "http2": true, "http3": true,
		"html4": true, "html5": true, "xhtml1": true, "webgl1": true, "webgl2": true,
		"tls10": true, "tls11": true, "tls12": true, "tls13": true, "sslv2": true, "sslv3": true,
		"win32": true, "win64": true, "arm32": true, "arm64": true, "amd64": true, "aarch64": true,
		"utf16": true, "utf32": true,
		"int16": true, "int32": true, "int64": true, "uint8": true, "uint16": true, "uint32": true, "uint64": true,
		"float32": true, "float64": true,
		"mpeg4": true, "h264": true, "h265": true, "imap4": true, "pop3s": true, "smtps": true,
		"1080p": true, "1440p": true, "2160p": true, "720p60": true, "1080p60": true,
	}

	// Steam 风格 5 位无元音全大写字母令牌黑名单（排除极少数无元音英文词及常见技术缩写）
	nonOTPUpperAlphaBlacklist = map[string]bool{
		"HTTPS": true, "CRYPT": true, "GLYPH": true, "MYTHS": true, "NYMPH": true,
		"PSYCH": true, "LYMPH": true, "SYNTH": true, "TRYST": true, "SHYLY": true,
		"MYSQL": true, "HTTPD": true, "SMTPD": true,
	}

	// 过滤称呼语（如“1234567890，您好：”）与时间/数量/样式单位（如“15 分钟”、“24px”、“8 hours”）
	reGreetingSuffix = regexp.MustCompile(`(?i)^\s*[,，:：!！]?\s*(?:您好|你好|先生|女士|同学|同學|用户|用戶|老师|老師|会员|會員|朋友|阁下|閣下)`)
	reUnitSuffix     = regexp.MustCompile(`(?i)^\s*(?:分钟|分鐘|分間|秒钟?|秒鐘?|秒間|小时|小時|時間|个?月|個?月|ヶ月|か月|星期|天|日|周|週|週間|年|元|角|分钱|分錢|円|次|位|封|条|條|个|個|折|倍|분간?|초간?|시간|개월|원|px\b|pt\b|em\b|rem\b|vh\b|vw\b|ms\b|min\b|mins\b|minutes?\b|hours?\b|hr\b|hrs\b|seconds?\b|sec\b|days?\b|kb\b|mb\b|gb\b)`)
	reGreetingPrefix = regexp.MustCompile(`(?i)(?:尊敬的|亲爱的|親愛的|致|你好|您好|\bhi\b|\bhello\b|\bhey\b|\bdear\b)[,， \t]*$`)
	reNonCodePrefix  = regexp.MustCompile(`(?i)(?:手机(?:号|号码)?|手機(?:號|號碼)?|尾号|尾號|账号|帐号|帳號|帳戶|賬號|賬戶|用户名|用戶名|登录名|登錄名|登入名|昵称|暱稱|设备(?:名称|型号)?|設備(?:名稱|型號)?|qq号?|订单号?|訂單號?|工单号?|工單號?|运单号?|運單號?|单号|單號|流水号?|流水號?|交易号?|交易號?|客服|群号?|群號?|总计|總計|合计|合計|金额|金額|编号|編號|优惠(?:码|代码)?|優惠(?:碼|代碼)?|折扣(?:码|代码)?|折扣(?:碼|代碼)?|兑换(?:码|代码)?|兌換(?:碼|代碼)?|邀请(?:码|代码)?|邀請(?:碼|代碼)?|推荐(?:码|代码)?|推薦(?:碼|代碼)?|邮政编码|郵政編碼|邮编|郵編|区号|區號|错误代码|錯誤代碼|错误码|錯誤碼|状态(?:码|代码)|狀態(?:碼|代碼)|股票代码|股票代碼|证券代码|證券代碼|基金代码|基金代碼|商品(?:编码|代码)|注文番号|受付番号|予約番号|会員番号|顧客番号|お問い合わせ番号|問い合わせ番号|伝票番号|追跡番号|電話番号|ユーザー名|合計|주문번호|접수번호|예약번호|회원번호|고객번호|문의번호|운송장번호|전화번호|사용자명|금액|합계|\busername\b|\buser\s*(?:id|name)\b|\blogin\s*name\b|\baccount\s*(?:id|name|number)\b|\border\s*(?:id|no|number|#)\b|\bticket\s*(?:id|no|number|#)\b|\binvoice\s*(?:id|no|number|#)\b|\b(?:zip|postal|area|country|promo|promotion|promotional|coupon|discount|voucher|referral|invite|invitation|tracking|tariff|hs|product|item|model|color|colour|dress|qr|bar|source|error|status|exit|return|http|response|sort|swift|bic|iban|mcc|sic|naics)\s*(?:codes?|pins?)?\b)\s*(?:为|為|是|は|는|은|is|=|:|：)?\s*$`)

	// Magic Link / 验证激活确认链接匹配规则
	reAnchorTag      = regexp.MustCompile(`(?is)<a\b[^>]*\bhref\s*=\s*["']([^"']+)["'][^>]*>(.*?)</a>`)
	reRawHTTPURL     = regexp.MustCompile(`(?i)https?://[^\s<>"')\]}，。；！]+`)
	reBadURLKeywords = regexp.MustCompile(`(?i)(unsubscribe|optout|opt-out|preferences|notification-settings|privacy|terms|legal|policy|helpcenter|support\.|careers|about|go\.microsoft\.com/fwlink|twitter\.com|facebook\.com|instagram\.com|linkedin\.com|youtube\.com|play\.google\.com|apps\.apple\.com|\.(?:png|jpg|jpeg|gif|svg|webp|ico|css|js|woff|woff2|ttf|pdf)(?:\?|$))`)
	reBadAnchorLabel = regexp.MustCompile(`(?i)(退订|退訂|取消订阅|取消訂閱|隐私|隱私|隱私權|条款|條款|帮助|幫助|支持|联系我们|聯絡我們|聯繫我們|了解详情|瞭解詳情|了解詳情|法律声明|法律聲明|隐私声明|隱私聲明|隱私權聲明|unsubscribe|privacy|terms|help|support|learn\s+more|view\s+in\s+browser|manage\s+preferences|配信停止|プライバシー|利用規約|ヘルプ|お問い合わせ)`)
	reGoodAnchorText = regexp.MustCompile(`(?i)(验证|驗證|确认|確認|激活|啟用|啟動|校验|校驗|绑定|綁定|完成注册|完成註冊|立即登录|立即登入|立即登錄|授权登录|授權登入|授權登錄|重置密码|重設密碼|重置密碼|恢复账号|恢复帐户|恢復帳號|恢復帳戶|检查活动|檢查活動|安全检查|安全檢查|批准|核准|verify|confirm|activate|validate|authorize|approve|magic\s*link|sign\s*in|log\s*in|complete\s+registration|reset\s+password|recover\s+account|check\s+activity|review\s+activity|accept\s+invitation|complete\s+setup|instant\s+sign[- ]?in|이메일\s*인증|인증하기|로그인|confirmer|vérifier|bestätigen|confirmar)`)
	reGoodURLPath    = regexp.MustCompile(`(?i)(verify|confirm|activate|validation|validate|bind|magic|authorize|approve|reset[-_]?password|safe/mail|token=|ticket=|code=|key=|auth[-_]?token|email[-_]?confirm|LinkID=[A-Za-z0-9_-]{12,})`)
	reTextLinkCtx    = regexp.MustCompile(`(?i)(点击|點擊|點選|链接|連結|验证|驗證|确认|確認|激活|啟用|啟動|校验|校驗|绑定|綁定|重置|重設|click|verify|confirm|activate|follow\s+this\s+link)`)
	reBlockBreakTag  = regexp.MustCompile(`(?i)(?:</\s*(?:p|div|tr|td|th|li|h[1-6]|blockquote|section|article)\s*>|<\s*br\s*/?>)`)

	// 显式前缀短码（如 OTP-619204 / CODE:123456 / PIN-482910），仅提取纯数字部分
	reExplicitPrefixedCode = regexp.MustCompile(`(?i)\b(?:OTP|CODE|PIN)[-:]([0-9]{4,8})\b`)

	// 纯文本回复楼层分隔线识别
	reQuotedOriginalLine   = regexp.MustCompile(`(?i)^-{3,}\s*(?:Original Message|原始邮件)\s*-{3,}$`)
	reQuotedUnderscoreLine = regexp.MustCompile(`^_{8,}$`)
	reQuotedOnWroteLine    = regexp.MustCompile(`(?i)^On\s+.+\s+wrote:\s*$`)
	reQuotedHeaderLine     = regexp.MustCompile(`(?i)^(?:from|发件人)\s*[:：]`)
)

// HTMLToPlainText 将富文本邮件 HTML 安全清洗为结构化可读纯文本（剥离 style/script/svg/MSO 注释与隐形填充符，保留段落换行）
func HTMLToPlainText(rawHTML string) string {
	if strings.TrimSpace(rawHTML) == "" {
		return ""
	}
	rawHTML = stripQuotedReplyHTML(rawHTML)
	s := reDataURIAttr.ReplaceAllString(rawHTML, " ")
	s = reHTMLComment.ReplaceAllString(s, " ")
	s = reEndIfResidue.ReplaceAllString(s, " ")
	s = reScriptBlock.ReplaceAllString(s, " ")
	s = reStyleBlock.ReplaceAllString(s, " ")
	s = reSVGBlock.ReplaceAllString(s, " ")
	s = reNoscriptBlock.ReplaceAllString(s, " ")
	s = reTitleBlock.ReplaceAllString(s, " ")
	s = reHiddenSpanDiv.ReplaceAllString(s, " ")

	s = reLineBreakTags.ReplaceAllString(s, "\n")
	s = reTableCellClose.ReplaceAllString(s, "  ")
	s = reHTMLTags.ReplaceAllString(s, " ")
	s = html.UnescapeString(s)
	s = stripInvisibleNoise(s)
	s = strings.ReplaceAll(s, "\r\n", "\n")
	s = strings.ReplaceAll(s, "\r", "\n")

	lines := strings.Split(s, "\n")
	cleanedLines := make([]string, 0, len(lines))
	for _, ln := range lines {
		trimmed := strings.TrimSpace(reHorizSpaces.ReplaceAllString(ln, " "))
		cleanedLines = append(cleanedLines, trimmed)
	}
	mergedLines := coalesceVerticalSingleCharCells(cleanedLines)
	joined := strings.Join(mergedLines, "\n")
	joined = reMultiNewlines.ReplaceAllString(joined, "\n\n")
	return strings.TrimSpace(joined)
}

// hasExactClassToken 按空格拆分 class 并做整词比较，避免把 wp-block-quote / pullquote 等普通模板引用样式误判为回复楼层
func hasExactClassToken(class string, tokens ...string) bool {
	for _, field := range strings.Fields(class) {
		for _, tok := range tokens {
			if field == tok {
				return true
			}
		}
	}
	return false
}

// isQuotedReplyHTMLContainer 判断起始标签是否为标准邮件客户端的回复引用楼层容器
func isQuotedReplyHTMLContainer(tag string, attrs map[string]string) bool {
	class := strings.ToLower(attrs["class"])
	id := strings.ToLower(strings.TrimSpace(attrs["id"]))
	switch tag {
	case "div":
		return hasExactClassToken(class, "gmail_quote", "gmail_quote_container", "yahoo_quoted") ||
			id == "appendonsend" ||
			id == "divrplyfwdmsg"
	case "blockquote":
		typ := strings.ToLower(strings.TrimSpace(attrs["type"]))
		return hasExactClassToken(class, "gmail_quote", "yahoo_quoted") || typ == "cite"
	}
	return false
}

// stripQuotedReplyHTML 基于 tokenizer 在 DOM 层级剥离整棵回复引用楼层子树，其余原始字节/文本完整保留
func stripQuotedReplyHTML(rawHTML string) string {
	lower := strings.ToLower(rawHTML)
	if !strings.Contains(lower, "quote") &&
		!strings.Contains(lower, "appendonsend") &&
		!strings.Contains(lower, "divrplyfwdmsg") &&
		!strings.Contains(lower, "cite") {
		return rawHTML
	}
	z := xhtml.NewTokenizer(strings.NewReader(rawHTML))
	var b strings.Builder
	b.Grow(len(rawHTML))
	var skipped strings.Builder
	skipTag := ""
	skipDepth := 0
	for {
		tt := z.Next()
		if tt == xhtml.ErrorToken {
			break
		}
		raw := z.Raw()
		if skipDepth > 0 {
			skipped.Write(raw)
			switch tt {
			case xhtml.StartTagToken:
				if tn, _ := z.TagName(); string(tn) == skipTag {
					skipDepth++
				}
			case xhtml.EndTagToken:
				if tn, _ := z.TagName(); string(tn) == skipTag {
					skipDepth--
					if skipDepth == 0 {
						skipTag = ""
						skipped.Reset()
					}
				}
			}
			continue
		}
		if tt == xhtml.StartTagToken {
			tn, hasAttr := z.TagName()
			tag := string(tn)
			if tag == "div" || tag == "blockquote" {
				attrs := make(map[string]string, 4)
				for hasAttr {
					var k, v []byte
					k, v, hasAttr = z.TagAttr()
					attrs[strings.ToLower(string(k))] = string(v)
				}
				if isQuotedReplyHTMLContainer(tag, attrs) {
					skipTag = tag
					skipDepth = 1
					skipped.Reset()
					continue
				}
			}
		}
		b.Write(raw)
	}
	// 引用容器在文档结尾仍未闭合（邮件 HTML 常见畸形结构）：无法可靠判定边界时保留原文，避免吞掉后续正文
	if skipDepth > 0 {
		b.WriteString(skipped.String())
	}
	return b.String()
}

// stripQuotedReplyPlainText 截断纯文本尾部明显的回复楼层分隔线之后的历史引用内容
// 仅当分隔线之前已有非空正文内容时才截断，避免误清空整封全引用邮件
func stripQuotedReplyPlainText(raw string) string {
	if raw == "" {
		return raw
	}
	s := strings.ReplaceAll(raw, "\r\n", "\n")
	s = strings.ReplaceAll(s, "\r", "\n")
	lines := strings.Split(s, "\n")
	hasPriorContent := func(end int) bool {
		for i := 0; i < end; i++ {
			if strings.TrimSpace(lines[i]) != "" {
				return true
			}
		}
		return false
	}
	nextNonEmpty := func(from int) string {
		for j := from; j < len(lines); j++ {
			if t := strings.TrimSpace(lines[j]); t != "" {
				return t
			}
		}
		return ""
	}
	for i := 0; i < len(lines); i++ {
		trimmed := strings.TrimSpace(lines[i])
		if trimmed == "" {
			continue
		}
		cut := false
		switch {
		case reQuotedOriginalLine.MatchString(trimmed) || reQuotedUnderscoreLine.MatchString(trimmed):
			if reQuotedHeaderLine.MatchString(nextNonEmpty(i + 1)) {
				cut = true
			}
		case reQuotedOnWroteLine.MatchString(trimmed):
			if strings.HasPrefix(nextNonEmpty(i+1), ">") {
				cut = true
			}
		}
		if cut && hasPriorContent(i) {
			return strings.Join(lines[:i], "\n")
		}
	}
	return raw
}

// coalesceVerticalSingleCharCells 将 Flex/Grid 块级标签拆成连续 4~8 行单字符方格的验证码（如 <div>8</div><div>4</div>...）还原为单行空格分隔序列
func coalesceVerticalSingleCharCells(lines []string) []string {
	if len(lines) < 4 {
		return lines
	}
	out := make([]string, 0, len(lines))
	for i := 0; i < len(lines); {
		if len(lines[i]) != 1 || !isASCIILetterOrDigit(rune(lines[i][0])) {
			out = append(out, lines[i])
			i++
			continue
		}
		cells := []string{lines[i]}
		j := i + 1
		for j < len(lines) && len(cells) < 9 {
			if lines[j] == "" {
				j++
				continue
			}
			if len(lines[j]) == 1 && isASCIILetterOrDigit(rune(lines[j][0])) {
				cells = append(cells, lines[j])
				j++
			} else {
				break
			}
		}
		// 仅当连续单字符格恰好为 4~8 位且至少含 1 位数字时合并为逐格候选行
		hasDigit := false
		for _, c := range cells {
			if c[0] >= '0' && c[0] <= '9' {
				hasDigit = true
				break
			}
		}
		if len(cells) >= 4 && len(cells) <= 8 && hasDigit {
			out = append(out, strings.Join(cells, " "))
			i = j
			continue
		}
		out = append(out, lines[i])
		i++
	}
	return out
}

// CleanSnippet 从纯文本或 HTML 生成单行干净摘要（不含 CSS 样式与隐形垫片）
func CleanSnippet(textBody, htmlBody string, maxRunes int) string {
	src := strings.TrimSpace(textBody)
	if src == "" || (strings.TrimSpace(htmlBody) != "" && IsCSSPollutedText(src)) {
		if fromHTML := HTMLToPlainText(htmlBody); fromHTML != "" {
			src = fromHTML
		}
	}
	src = stripInvisibleNoise(src)
	src = reSpaces.ReplaceAllString(src, " ")
	src = strings.TrimSpace(src)
	if maxRunes > 0 {
		runes := []rune(src)
		if len(runes) > maxRunes {
			return string(runes[:maxRunes]) + "…"
		}
	}
	return src
}

// IsCSSPollutedText 检测文本是否混入了未剥离的 <style> CSS 规则源码
func IsCSSPollutedText(s string) bool {
	trimmed := strings.TrimSpace(s)
	if trimmed == "" {
		return false
	}
	lower := strings.ToLower(trimmed)
	if strings.Contains(lower, "-webkit-text-size-adjust") ||
		strings.Contains(lower, "-ms-text-size-adjust") ||
		strings.Contains(lower, ".externalclass") ||
		strings.HasPrefix(lower, "body {") ||
		strings.HasPrefix(lower, "body{") {
		return true
	}
	if len(reCSSRuleHint.FindAllStringIndex(trimmed, 3)) >= 2 {
		return true
	}
	return false
}

func stripInvisibleNoise(s string) string {
	if s == "" {
		return ""
	}
	var b strings.Builder
	b.Grow(len(s))
	for _, r := range s {
		switch {
		case r == '\u00a0' || (r >= '\u2000' && r <= '\u200a') || r == '\u202f' || r == '\u205f' || r == '\u3000':
			b.WriteByte(' ')
		case r == '\u034f' || r == '\ufeff' || r == '\u00ad':
			continue
		case r >= '\u200b' && r <= '\u200f':
			continue
		case r >= '\u202a' && r <= '\u202e':
			continue
		case r >= '\u2060' && r <= '\u206f':
			continue
		default:
			b.WriteRune(r)
		}
	}
	return b.String()
}

// Extract 从邮件主题、纯文本正文与 HTML 正文中提取最高置信度的验证码（无匹配则返回空字符串）
func Extract(subject, textBody, htmlBody string) string {
	return ExtractWithHints(subject, textBody, htmlBody)
}

const (
	maxOTPTextScanBytes = 64 * 1024
	maxOTPHTMLScanBytes = 1024 * 1024
)

func truncateUTF8Bytes(s string, maxBytes int) string {
	if maxBytes <= 0 || len(s) <= maxBytes {
		return s
	}
	hi := maxBytes
	for hi > 0 && !utf8.RuneStart(s[hi]) {
		hi--
	}
	return s[:hi]
}

func truncateUTF8Runes(s string, maxRunes int) string {
	if maxRunes <= 0 || utf8.RuneCountInString(s) <= maxRunes {
		return s
	}
	count := 0
	for idx := range s {
		if count == maxRunes {
			return s[:idx]
		}
		count++
	}
	return s
}

// ExtractWithHints 支持额外传入收件人/关联邮箱地址（如 1234567890@qq.com），自动将邮箱前缀数字加入防误判排除集
func ExtractWithHints(subject, textBody, htmlBody string, recipientHints ...string) string {
	subject = truncateUTF8Bytes(subject, 4*1024)
	textBody = truncateUTF8Bytes(textBody, maxOTPTextScanBytes)
	htmlBody = truncateUTF8Bytes(htmlBody, maxOTPHTMLScanBytes)

	plainFromHTML := ""
	if strings.TrimSpace(htmlBody) != "" {
		plainFromHTML = truncateUTF8Bytes(HTMLToPlainText(htmlBody), maxOTPTextScanBytes)
	}
	excluded := collectExcludedTokens(subject, textBody, plainFromHTML, recipientHints...)

	cleanSubj := sanitizeText(subject)
	effectiveText := textBody
	if strings.TrimSpace(htmlBody) != "" && IsCSSPollutedText(effectiveText) {
		effectiveText = ""
	}
	effectiveText = stripQuotedReplyPlainText(effectiveText)
	cleanText := sanitizeText(effectiveText)
	cleanHTML := ""
	if plainFromHTML != "" {
		cleanHTML = sanitizeText(plainFromHTML)
	}
	if cleanText == "" {
		cleanText = cleanHTML
	} else if cleanHTML != "" && cleanHTML != cleanText {
		cleanText = cleanText + "\n" + cleanHTML
	}

	combined := cleanSubj + "\n" + cleanText
	if !reKeywordsGate.MatchString(combined) && !reGooglePrefixed.MatchString(combined) {
		return ""
	}

	// 1. 优先从主题中直接匹配显式高置信规则（许多平台标题直接带验证码，噪声最低）
	if code := matchDirectPatterns(cleanSubj, reExplicitDirectPatterns, excluded); code != "" {
		return code
	}

	// 2. 正文显式高置信模板匹配（如“您的验证码是：271099”，不被上方无引导词的“邮箱验证码”标题抢跑）
	if code := matchDirectPatterns(cleanText, reExplicitDirectPatterns, excluded); code != "" {
		return code
	}

	// 3. 主题与正文的紧凑括号/引号直连匹配
	if code := matchDirectPatterns(cleanSubj, reLooseDirectPatterns, excluded); code != "" {
		return code
	}
	if code := matchDirectPatterns(cleanText, reLooseDirectPatterns, excluded); code != "" {
		return code
	}

	// 4. 锚点邻近窗口评分匹配（处理换行、表格排版把“验证码”和“数字”拆开的情况）
	if code := scoreWindowCandidates(cleanSubj, true, excluded); code != "" {
		return code
	}
	if code := scoreWindowCandidates(cleanText, false, excluded); code != "" {
		return code
	}

	// 5. 跨标题-正文首段联合窗口兜底（处理标题写“2FA 设置代码/登录验证码”、正文直接给出数字而不重复“验证码”一词的极简模板）
	if cleanSubj != "" && cleanText != "" && reKeywordsGate.MatchString(cleanSubj) {
		headCombined := cleanSubj + "\n" + truncateUTF8Runes(cleanText, 160)
		if code := scoreWindowCandidates(headCombined, false, excluded); code != "" {
			return code
		}
	}
	return ""
}

func collectExcludedTokens(subject, textBody, plainHTMLText string, hints ...string) map[string]bool {
	excluded := make(map[string]bool)
	addEmailLocal := func(rawEmail string, strictAssetSkip bool) {
		for _, m := range reEmails.FindAllString(rawEmail, -1) {
			if strictAssetSkip && reStaticImageEmail.MatchString(m) {
				continue
			}
			at := strings.IndexByte(m, '@')
			if at <= 0 {
				continue
			}
			local := strings.TrimSpace(m[:at])
			if plus := strings.IndexByte(local, '+'); plus > 0 {
				local = local[:plus]
			}
			norm := canonicalExcludeKey(local)
			if len(norm) >= 4 {
				excluded[norm] = true
			}
		}
	}

	for _, h := range hints {
		if strings.TrimSpace(h) != "" {
			addEmailLocal(h, false)
		}
	}
	addEmailLocal(subject, true)
	addEmailLocal(textBody, true)
	addEmailLocal(plainHTMLText, true)
	return excluded
}

func normalizeCandidateCode(raw string) string {
	var b strings.Builder
	b.Grow(len(raw))
	for _, r := range strings.TrimSpace(raw) {
		if unicode.IsSpace(r) {
			continue
		}
		b.WriteRune(r)
	}
	s := b.String()
	// 纯数字单连字符验证码（如 417-932、1234-5678）消去连字符输出连续纯数字；含字母（G4K-9M2）保留连字符
	if strings.Count(s, "-") == 1 {
		stripped := strings.ReplaceAll(s, "-", "")
		if stripped != "" {
			allDigits := true
			for i := 0; i < len(stripped); i++ {
				if stripped[i] < '0' || stripped[i] > '9' {
					allDigits = false
					break
				}
			}
			if allDigits {
				return stripped
			}
		}
	}
	return s
}

func canonicalExcludeKey(raw string) string {
	var b strings.Builder
	b.Grow(len(raw))
	for _, r := range strings.TrimSpace(raw) {
		if unicode.IsSpace(r) || r == '-' {
			continue
		}
		b.WriteRune(unicode.ToUpper(r))
	}
	return b.String()
}

// ExtractVerifyURL 智能提取邮件中的激活、邮箱绑定、魔法登录或安全确认链接（严格过滤退订、隐私政策与静态资源）
func ExtractVerifyURL(subject, textBody, htmlBody string) string {
	subject = truncateUTF8Bytes(subject, 4*1024)
	textBody = truncateUTF8Bytes(textBody, maxOTPTextScanBytes)
	htmlBody = truncateUTF8Bytes(htmlBody, maxOTPHTMLScanBytes)
	bestURL := ""
	bestScore := 0

	subjHasIntent := reGoodAnchorText.MatchString(subject)

	// 1. 优先扫描 HTML <a href="...">按钮文字</a>
	if strings.TrimSpace(htmlBody) != "" {
		matches := reAnchorTag.FindAllStringSubmatchIndex(htmlBody, -1)
		for _, m := range matches {
			if len(m) < 6 || m[2] < 0 || m[3] < 0 || m[4] < 0 || m[5] < 0 {
				continue
			}
			rawHref := cleanExtractedURL(htmlBody[m[2]:m[3]])
			if !isCandidateHTTPURL(rawHref) {
				continue
			}
			// 无查询参数的静态通用登录入口（如页脚 Sign in 按钮）不是一次性 Magic Link，直接跳过
			if isBareLoginEntryURL(rawHref) {
				continue
			}
			label := strings.TrimSpace(html.UnescapeString(reHTMLTags.ReplaceAllString(htmlBody[m[4]:m[5]], " ")))
			if reBadAnchorLabel.MatchString(label) {
				continue
			}
			// 若 <a> 锚文本本身是裸 URL 或为空（如 "隱私權聲明: <a href=...>https://...</a>"），检查同行前置短文本防误提隐私/条款声明链接
			if label == "" || strings.HasPrefix(strings.ToLower(label), "http://") || strings.HasPrefix(strings.ToLower(label), "https://") {
				beforeRaw, _ := sliceAroundUTF8(htmlBody, m[0], m[1], 120, 0)
				if brLocs := reBlockBreakTag.FindAllStringIndex(beforeRaw, -1); len(brLocs) > 0 {
					beforeRaw = beforeRaw[brLocs[len(brLocs)-1][1]:]
				}
				beforePlain := strings.TrimSpace(html.UnescapeString(reHTMLTags.ReplaceAllString(beforeRaw, " ")))
				if nl := strings.LastIndexByte(beforePlain, '\n'); nl >= 0 {
					beforePlain = strings.TrimSpace(beforePlain[nl+1:])
				}
				if reBadAnchorLabel.MatchString(beforePlain) {
					continue
				}
			}

			score := 0
			if reGoodAnchorText.MatchString(label) {
				score += 65
			}
			if reGoodURLPath.MatchString(rawHref) {
				score += 45
			}
			if subjHasIntent && score > 0 {
				score += 15
			}
			if len(rawHref) > 48 && strings.Contains(rawHref, "?") {
				score += 8
			}

			if score > bestScore {
				bestScore = score
				bestURL = rawHref
			}
		}
	}

	// 2. 扫描纯文本正文中的裸链接及上下文提示
	if strings.TrimSpace(textBody) != "" {
		unescaped := html.UnescapeString(textBody)
		idxs := reRawHTTPURL.FindAllStringIndex(unescaped, -1)
		for _, loc := range idxs {
			rawHref := cleanExtractedURL(unescaped[loc[0]:loc[1]])
			if !isCandidateHTTPURL(rawHref) {
				continue
			}
			beforeCtx, _ := sliceAroundUTF8(unescaped, loc[0], loc[1], 80, 0)
			if reBadAnchorLabel.MatchString(beforeCtx) {
				continue
			}

			score := 0
			if reGoodURLPath.MatchString(rawHref) {
				score += 50
			}
			if reTextLinkCtx.MatchString(beforeCtx) {
				score += 35
			}
			if subjHasIntent && score > 0 {
				score += 15
			}

			if score > bestScore {
				bestScore = score
				bestURL = rawHref
			}
		}
	}

	if bestScore >= 50 {
		return bestURL
	}
	return ""
}

func isBareLoginEntryURL(rawHref string) bool {
	u, err := url.Parse(rawHref)
	if err != nil || u.RawQuery != "" {
		return false
	}
	switch strings.ToLower(strings.TrimRight(u.Path, "/")) {
	case "/login", "/signin", "/sign-in", "/log-in", "/auth", "/account", "/dashboard", "/home", "/settings":
		return true
	}
	return false
}

func cleanExtractedURL(raw string) string {
	s := strings.TrimSpace(html.UnescapeString(raw))
	s = strings.TrimRight(s, ".,;!?'\">)]}，。；！）】")
	return s
}

func isCandidateHTTPURL(raw string) bool {
	if raw == "" || len(raw) > 2048 {
		return false
	}
	lower := strings.ToLower(raw)
	if !strings.HasPrefix(lower, "http://") && !strings.HasPrefix(lower, "https://") {
		return false
	}
	if reBadURLKeywords.MatchString(raw) {
		return false
	}
	u, err := url.Parse(raw)
	if err != nil || u.Host == "" {
		return false
	}
	// 纯域名根路径（如 https://account.apple.com 或 https://portal.example.com/）通常是官网入口而非一次性验证链接
	cleanPath := strings.Trim(u.Path, "/")
	if cleanPath == "" && u.RawQuery == "" {
		return false
	}
	return true
}

func matchDirectPatterns(text string, patterns []*regexp.Regexp, excluded map[string]bool) string {
	if text == "" {
		return ""
	}
	if m := reGooglePrefixed.FindStringSubmatchIndex(text); len(m) >= 4 {
		val := text[m[2]:m[3]]
		if isTokenIsolated(text, m[0], m[3]) && !excluded[canonicalExcludeKey(val)] {
			return val
		}
	}
	for _, re := range patterns {
		subIdxs := re.FindAllStringSubmatchIndex(text, -1)
		for _, idx := range subIdxs {
			if len(idx) < 4 || idx[2] < 0 || idx[3] < 0 {
				continue
			}
			cStart, cEnd := idx[2], idx[3]
			if !isTokenIsolated(text, cStart, cEnd) || !isSpacedTokenComplete(text, cStart, cEnd) {
				continue
			}
			rawCand := strings.TrimSpace(text[cStart:cEnd])
			normCand := normalizeCandidateCode(rawCand)
			if isContextualNonOTP(text, cStart, cEnd, normCand, excluded) {
				continue
			}
			if isValidCodeCandidate(normCand, true) {
				return normCand
			}
		}
	}
	if m := reExplicitPrefixedCode.FindStringSubmatchIndex(text); len(m) >= 4 {
		val := text[m[2]:m[3]]
		if isTokenIsolated(text, m[0], m[1]) &&
			!excluded[canonicalExcludeKey(val)] &&
			!isContextualNonOTP(text, m[2], m[3], val, excluded) &&
			isValidCodeCandidate(val, true) {
			return val
		}
	}
	return ""
}

// isSpacedTokenComplete 确保逐格空格分隔候选（如 "6 6 3 4"）不是更长逐格混合序列（如 "6 6 3 4 f 0"）被截断的残片
func isSpacedTokenComplete(text string, start, end int) bool {
	seg := text[start:end]
	if !strings.ContainsAny(seg, " \t") {
		return true
	}
	if start > 0 {
		before, _ := sliceAroundUTF8(text, start, end, 12, 0)
		if idx := strings.LastIndexByte(before, '\n'); idx >= 0 {
			before = before[idx+1:]
		}
		if reSpacedLeadCell.MatchString(before) {
			return false
		}
	}
	if end < len(text) {
		_, after := sliceAroundUTF8(text, start, end, 0, 24)
		if idx := strings.IndexByte(after, '\n'); idx >= 0 {
			after = after[:idx]
		}
		if m := reSpacedTailCell.FindStringSubmatch(after); len(m) == 3 {
			// 放行英文单字母词后紧接正常多字母英文单词（如 "Your code is 1 2 3 4 a single-use pin"）
			if (m[1] == "a" || m[1] == "A" || m[1] == "I") && reEnglishNextWord.MatchString(m[2]) {
				return true
			}
			return false
		}
	}
	return true
}

func scoreWindowCandidates(text string, inSubject bool, excluded map[string]bool) string {
	if text == "" {
		return ""
	}
	anchors := reAnchorLoc.FindAllStringIndex(text, -1)
	if len(anchors) == 0 {
		return ""
	}

	type anchorMeta struct {
		start    int
		end      int
		explicit bool
	}
	anchorList := make([]anchorMeta, 0, len(anchors))
	for _, a := range anchors {
		_, tail := sliceAroundUTF8(text, a[0], a[1], 0, 16)
		anchorList = append(anchorList, anchorMeta{
			start:    a[0],
			end:      a[1],
			explicit: reExplicitFollow.MatchString(tail),
		})
	}

	type candidate struct {
		val              string
		start            int
		end              int
		score            int
		tightAfterAnchor bool
	}

	var cands []candidate

	for _, idx := range reSpacedDigitsCand.FindAllStringIndex(text, -1) {
		if !isTokenIsolated(text, idx[0], idx[1]) || !isSpacedTokenComplete(text, idx[0], idx[1]) {
			continue
		}
		norm := normalizeCandidateCode(text[idx[0]:idx[1]])
		if isContextualNonOTP(text, idx[0], idx[1], norm, excluded) || !isValidCodeCandidate(norm, false) {
			continue
		}
		base := 38
		if len(norm) == 6 {
			base += 20
		}
		cands = append(cands, candidate{val: norm, start: idx[0], end: idx[1], score: base})
	}

	for _, idx := range reSpacedAlnumCand.FindAllStringIndex(text, -1) {
		if !isTokenIsolated(text, idx[0], idx[1]) || !isSpacedTokenComplete(text, idx[0], idx[1]) {
			continue
		}
		norm := normalizeCandidateCode(text[idx[0]:idx[1]])
		if !hasBothAlphaAndDigit(norm) ||
			isContextualNonOTP(text, idx[0], idx[1], norm, excluded) ||
			!isValidCodeCandidate(norm, false) {
			continue
		}
		base := 36
		if len(norm) == 6 {
			base += 12
		}
		cands = append(cands, candidate{val: norm, start: idx[0], end: idx[1], score: base})
	}

	for _, idx := range reGroupedDigitsCand.FindAllStringIndex(text, -1) {
		if !isTokenIsolated(text, idx[0], idx[1]) {
			continue
		}
		norm := normalizeCandidateCode(text[idx[0]:idx[1]])
		if isContextualNonOTP(text, idx[0], idx[1], norm, excluded) || !isValidCodeCandidate(norm, false) {
			continue
		}
		base := 36
		if len(norm) == 6 {
			base += 18
		}
		cands = append(cands, candidate{val: norm, start: idx[0], end: idx[1], score: base})
	}

	for _, idx := range reHyphenCand.FindAllStringSubmatchIndex(text, -1) {
		val := text[idx[2]:idx[3]]
		norm := normalizeCandidateCode(val)
		if !isTokenIsolated(text, idx[2], idx[3]) ||
			isContextualNonOTP(text, idx[2], idx[3], norm, excluded) ||
			!isValidCodeCandidate(val, false) {
			continue
		}
		base := 36
		if len(strings.ReplaceAll(val, "-", "")) == 6 {
			base += 16
		}
		cands = append(cands, candidate{val: norm, start: idx[2], end: idx[3], score: base})
	}

	for _, idx := range reDigitsCand.FindAllStringSubmatchIndex(text, -1) {
		val := text[idx[2]:idx[3]]
		if !isTokenIsolated(text, idx[2], idx[3]) ||
			isContextualNonOTP(text, idx[2], idx[3], val, excluded) ||
			!isValidCodeCandidate(val, false) {
			continue
		}
		base := 30
		if len(val) == 6 {
			base += 20
		} else if len(val) == 4 || len(val) == 5 || len(val) == 8 {
			base += 10
		}
		cands = append(cands, candidate{val: val, start: idx[2], end: idx[3], score: base})
	}

	for _, idx := range reAlphaCand.FindAllStringSubmatchIndex(text, -1) {
		val := text[idx[2]:idx[3]]
		if !isTokenIsolated(text, idx[2], idx[3]) ||
			isContextualNonOTP(text, idx[2], idx[3], val, excluded) {
			continue
		}
		if hasBothAlphaAndDigit(val) {
			if !isValidCodeCandidate(val, false) {
				continue
			}
			base := 35
			if len(val) == 6 {
				base += 10
			}
			cands = append(cands, candidate{val: val, start: idx[2], end: idx[3], score: base})
			continue
		}
		if !inSubject && isUpperAlphaOTP(val) && isStandaloneLineToken(text, idx[2], idx[3]) {
			// Steam 风格独立成行 5 位全大写令牌，仅在紧邻验证码锚点之后（dist <= 16）才纳入评分
			nearAnchor := false
			for _, a := range anchorList {
				if idx[2] >= a.end && utf8.RuneCountInString(text[a.end:idx[2]]) <= 16 {
					nearAnchor = true
					break
				}
			}
			if nearAnchor {
				cands = append(cands, candidate{val: val, start: idx[2], end: idx[3], score: 34, tightAfterAnchor: true})
			}
		}
	}

	bestCode := ""
	bestScore := 0

	for _, c := range cands {
		maxRange := 180
		bonusCap := 110
		if inSubject {
			maxRange = 65
			bonusCap = 65
		}

		candBest := 0
		for _, a := range anchorList {
			var dist int
			afterAnchor := false
			if c.start >= a.end {
				dist = utf8.RuneCountInString(text[a.end:c.start])
				afterAnchor = true
			} else if a.start >= c.end {
				dist = utf8.RuneCountInString(text[c.end:a.start])
			} else {
				continue
			}
			if c.tightAfterAnchor && (!afterAnchor || dist > 16) {
				continue
			}
			if dist > maxRange {
				continue
			}

			distBonus := bonusCap - dist
			if distBonus < 0 {
				distBonus = 0
			}
			total := c.score + distBonus
			if afterAnchor {
				total += 15
				if a.explicit {
					total += 28
				}
			}
			if inSubject {
				total += 25
			}
			if total > candBest {
				candBest = total
			}
		}

		if candBest > bestScore {
			bestScore = candBest
			bestCode = c.val
		}
	}

	if bestScore >= 65 {
		return bestCode
	}
	return ""
}

func isValidCodeCandidate(s string, nearDirectAnchor bool) bool {
	if strings.Contains(s, "-") {
		parts := strings.Split(s, "-")
		if len(parts) != 2 || len(parts[0]) < 2 || len(parts[1]) < 2 {
			return false
		}
		if len(parts[0]) == 4 && len(parts[1]) == 4 {
			y1, e1 := strconv.Atoi(parts[0])
			y2, e2 := strconv.Atoi(parts[1])
			if e1 == nil && e2 == nil && y1 >= 1900 && y1 <= 2099 && y2 >= 1900 && y2 <= 2099 {
				return false
			}
		}
	}
	clean := strings.ReplaceAll(s, "-", "")
	if len(clean) < 4 || len(clean) > 8 {
		return false
	}
	allDigits := true
	for i := 0; i < len(clean); i++ {
		ch := clean[i]
		if ch < '0' || ch > '9' {
			allDigits = false
			break
		}
	}
	if allDigits {
		// 避免把常见公历年份（如页脚 © 2026）误判成 4 位验证码
		if len(clean) == 4 && !nearDirectAnchor {
			if yr, err := strconv.Atoi(clean); err == nil && yr >= 1990 && yr <= 2035 {
				return false
			}
		}
		return true
	}
	if nearDirectAnchor && isUpperAlphaOTP(clean) {
		return true
	}
	if !hasBothAlphaAndDigit(clean) {
		return false
	}
	if reInlineNumUnit.MatchString(clean) || nonOTPTokenBlacklist[strings.ToLower(clean)] {
		return false
	}
	if !nearDirectAnchor {
		if reTitleWordDigits.MatchString(clean) {
			return false
		}
		if !isLowerHex(clean) && reLowerWordDigits.MatchString(clean) {
			return false
		}
	}
	return true
}

func isLowerHex(s string) bool {
	if s == "" {
		return false
	}
	for i := 0; i < len(s); i++ {
		c := s[i]
		if !((c >= '0' && c <= '9') || (c >= 'a' && c <= 'f')) {
			return false
		}
	}
	return true
}

// isUpperAlphaOTP 判断是否为 Steam 风格的 5 位无元音全大写纯字母令牌（如 BHYFB、NFPCH）
func isUpperAlphaOTP(s string) bool {
	if len(s) != 5 {
		return false
	}
	for i := 0; i < 5; i++ {
		c := s[i]
		if c < 'A' || c > 'Z' {
			return false
		}
		switch c {
		case 'A', 'E', 'I', 'O', 'U':
			return false
		}
	}
	return !nonOTPUpperAlphaBlacklist[s]
}

// isStandaloneLineToken 判断候选片段是否独立成行（同一直行前后仅含空白字符）
func isStandaloneLineToken(text string, start, end int) bool {
	lineStart := strings.LastIndexByte(text[:start], '\n') + 1
	if strings.TrimSpace(text[lineStart:start]) != "" {
		return false
	}
	rest := text[end:]
	if nl := strings.IndexByte(rest, '\n'); nl >= 0 {
		rest = rest[:nl]
	}
	return strings.TrimSpace(rest) == ""
}

func hasBothAlphaAndDigit(s string) bool {
	hasA, hasD := false, false
	for i := 0; i < len(s); i++ {
		c := s[i]
		switch {
		case c >= '0' && c <= '9':
			hasD = true
		case (c >= 'A' && c <= 'Z') || (c >= 'a' && c <= 'z'):
			hasA = true
		default:
			return false
		}
	}
	return hasA && hasD
}

func isASCIILetterOrDigit(r rune) bool {
	return (r >= '0' && r <= '9') || (r >= 'a' && r <= 'z') || (r >= 'A' && r <= 'Z')
}

// isTokenIsolated 确保候选验证码前后没有紧挨其它数字/字母或货币/路径符号（按完整 UTF-8 字符解码，避免单字节 0xA5 误杀“入/日/严”等汉字）
func isTokenIsolated(text string, start, end int) bool {
	if start > 0 {
		prev, _ := utf8.DecodeLastRuneInString(text[:start])
		if isASCIILetterOrDigit(prev) || prev == '#' || prev == '$' || prev == '¥' || prev == '￥' || prev == '.' || prev == '/' || prev == '-' || prev == '_' || prev == '@' {
			return false
		}
	}
	if end < len(text) {
		next, size := utf8.DecodeRuneInString(text[end:])
		if isASCIILetterOrDigit(next) || next == '%' || next == '/' || next == '-' || next == '_' || next == '@' {
			return false
		}
		// 仅当句点后紧接字母或数字（如小数 1280.00、版本号 v2.1045 或文件名）时视为非独立 Token，放行英文句末句号 "code is 582910."
		if next == '.' && end+size < len(text) {
			afterDot, _ := utf8.DecodeRuneInString(text[end+size:])
			if isASCIILetterOrDigit(afterDot) {
				return false
			}
		}
	}
	return true
}

// sliceAroundUTF8 安全截取 [start, end) 左右指定字节预算内的上下文，自动对齐 UTF-8 字符边界防止产生非法多字节截断
func sliceAroundUTF8(s string, start, end, beforeBytes, afterBytes int) (before, after string) {
	if start < 0 {
		start = 0
	}
	if start > len(s) {
		start = len(s)
	}
	if end < start {
		end = start
	}
	if end > len(s) {
		end = len(s)
	}

	if beforeBytes > 0 && start > 0 {
		lo := start - beforeBytes
		if lo < 0 {
			lo = 0
		}
		for lo < start && !utf8.RuneStart(s[lo]) {
			lo++
		}
		before = s[lo:start]
	}

	if afterBytes > 0 && end < len(s) {
		hi := end + afterBytes
		if hi >= len(s) {
			hi = len(s)
		} else {
			for hi > end && !utf8.RuneStart(s[hi]) {
				hi--
			}
		}
		after = s[end:hi]
	}
	return before, after
}

func isContextualNonOTP(text string, start, end int, normVal string, excluded map[string]bool) bool {
	key := canonicalExcludeKey(normVal)
	if excluded[key] || excluded[strings.ToUpper(normVal)] {
		return true
	}

	beforeSlice, afterSlice := sliceAroundUTF8(text, start, end, 36, 36)
	if reGreetingSuffix.MatchString(afterSlice) || reUnitSuffix.MatchString(afterSlice) {
		return true
	}
	sameLineBefore := beforeSlice
	if nl := strings.LastIndexByte(sameLineBefore, '\n'); nl >= 0 {
		sameLineBefore = sameLineBefore[nl+1:]
	}
	if reGreetingPrefix.MatchString(sameLineBefore) {
		return true
	}
	if reNonCodePrefix.MatchString(sameLineBefore) {
		return true
	}
	if strings.TrimSpace(sameLineBefore) == "" && reNonCodePrefix.MatchString(beforeSlice) {
		// 跨换行命中非码标签时，回溯完整上一非空行：若含验证码锚点则属于引导语而非纯字段标签
		prevLine := strings.TrimRightFunc(text[:start], unicode.IsSpace)
		if nl := strings.LastIndexByte(prevLine, '\n'); nl >= 0 {
			prevLine = prevLine[nl+1:]
		}
		if !reAnchorLoc.MatchString(prevLine) {
			return true
		}
	}
	return false
}

func sanitizeHTML(rawHTML string) string {
	return sanitizeText(HTMLToPlainText(rawHTML))
}

func sanitizeText(raw string) string {
	if raw == "" {
		return ""
	}
	s := html.UnescapeString(raw)
	s = stripInvisibleNoise(s)
	s = reCopyrightLn.ReplaceAllString(s, " ")
	s = reUSStateZip.ReplaceAllString(s, " ")
	s = reStreetAddr.ReplaceAllString(s, " ")
	s = reAngleURLs.ReplaceAllString(s, " [url] ")
	s = reURLs.ReplaceAllString(s, " [url] ")
	s = reEmails.ReplaceAllString(s, " [email] ")
	s = reHexColor.ReplaceAllString(s, " ")
	s = reFullDate.ReplaceAllString(s, " ")
	s = reClockTime.ReplaceAllString(s, " ")
	s = strings.ReplaceAll(s, "\r\n", "\n")
	s = strings.ReplaceAll(s, "\r", "\n")
	lines := strings.Split(s, "\n")
	for i, ln := range lines {
		lines[i] = strings.TrimSpace(reHorizSpaces.ReplaceAllString(ln, " "))
	}
	return strings.TrimSpace(reMultiNewlines.ReplaceAllString(strings.Join(lines, "\n"), "\n\n"))
}
