import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import {
  MailOpen,
  Mail,
  Star,
  Trash2,
  Download,
  Copy,
  Check,
  FileText,
  Code2,
  Paperclip,
  KeyRound,
  Languages,
  Loader2,
  ArrowLeft,
  RefreshCw,
  Image as ImageIcon,
  ShieldCheck,
  Link2,
  ExternalLink,
} from 'lucide-react';
import {
  api,
  copyText,
  formatBytes,
  type MessageDetail as MessageDetailType,
} from '../api/client';
import { IS_LITE_EDITION } from '../edition';
import { buildMailSandboxUrl } from '../hooks/useMailTranslation';
import { useI18n } from '../i18n';
import {
  useMailDisplayPrefs,
  type DefaultMailBodyMode,
} from '../mailPrefs';
import type { ResolvedTheme } from '../theme';
import { NativeRichMailBody } from '../tg/NativeRichMailBody';
import { MailSandboxFrame } from './MailSandboxFrame';

interface MessageDetailProps {
  detail: MessageDetailType | null;
  loading: boolean;
  resolvedTheme: ResolvedTheme;
  onBackMobile: () => void;
  onOpenPalette?: () => void;
  onToggleRead: (detail: MessageDetailType) => void;
  onToggleStar: (detail: MessageDetailType) => void;
  onDelete: (detail: MessageDetailType) => void;
}

export const MessageDetail: React.FC<MessageDetailProps> = ({
  detail,
  loading,
  resolvedTheme,
  onBackMobile,
  onOpenPalette,
  onToggleRead,
  onToggleStar,
  onDelete,
}) => {
  const { isEn, tr } = useI18n();
  const {
    defaultBodyMode,
    allowRemoteImages: defaultAllowRemoteImages,
    setDefaultBodyMode,
    setAllowRemoteImages: setGlobalAllowRemoteImages,
  } = useMailDisplayPrefs();
  const [bodyMode, setBodyMode] = useState<DefaultMailBodyMode>(defaultBodyMode);
  const viewMode: 'html' | 'text' = bodyMode === 'plain' ? 'text' : 'html';
  const [copiedOTP, setCopiedOTP] = useState(false);
  const [copiedVerify, setCopiedVerify] = useState(false);
  // 夜间模式下若选「原信排版」或手动切原色纸张，则保持原版白底渲染
  const [forceLightMail, setForceLightMail] = useState(
    defaultBodyMode === 'original'
  );
  const [allowRemoteImages, setAllowRemoteImages] = useState<boolean>(
    defaultAllowRemoteImages
  );

  const [showTranslated, setShowTranslated] = useState(false);
  const [transMode, setTransMode] = useState<'zh' | 'bilingual'>('zh');
  const [translating, setTranslating] = useState(false);
  const [translatedSubject, setTranslatedSubject] = useState(
    detail?.translated_subject || ''
  );
  const [translatedBody, setTranslatedBody] = useState(
    detail?.translated_body || ''
  );
  const [translatedHTML, setTranslatedHTML] = useState(
    detail?.translated_html || ''
  );
  const [hasTranslatedHTML, setHasTranslatedHTML] = useState(
    Boolean(detail?.has_translated_html)
  );
  const [transRev, setTransRev] = useState(0);
  const [translateErr, setTranslateErr] = useState('');
  const translateReqSeqRef = useRef(0);
  const richScrollRef = useRef<HTMLDivElement | null>(null);
  const [trackedDetailId, setTrackedDetailId] = useState<number | null>(
    detail?.id ?? null
  );
  const [showInitialLoading, setShowInitialLoading] = useState(false);

  // 渲染期同步对齐新邮件状态，避免 useEffect 晚一帧重置造成二次渲染闪烁
  if ((detail?.id ?? null) !== trackedDetailId) {
    setTrackedDetailId(detail?.id ?? null);
    setShowTranslated(false);
    setTranslating(false);
    setTranslateErr('');
    setBodyMode(defaultBodyMode);
    setForceLightMail(defaultBodyMode === 'original');
    setAllowRemoteImages(defaultAllowRemoteImages);
    setTranslatedSubject(detail?.translated_subject || '');
    setTranslatedBody(detail?.translated_body || '');
    setTranslatedHTML(detail?.translated_html || '');
    setHasTranslatedHTML(Boolean(detail?.has_translated_html));
    setTransRev(0);
    setCopiedOTP(false);
    setCopiedVerify(false);
  }

  useLayoutEffect(() => {
    if (richScrollRef.current) {
      richScrollRef.current.scrollTop = 0;
    }
  }, [detail?.id, bodyMode]);

  useEffect(() => {
    setBodyMode(defaultBodyMode);
    setForceLightMail(defaultBodyMode === 'original');
  }, [defaultBodyMode]);

  useEffect(() => {
    setAllowRemoteImages(defaultAllowRemoteImages);
  }, [defaultAllowRemoteImages]);

  useEffect(() => {
    translateReqSeqRef.current++;
  }, [detail?.id]);

  useEffect(() => {
    if (!loading || detail) {
      setShowInitialLoading(false);
      return;
    }
    const timer = window.setTimeout(() => {
      setShowInitialLoading(true);
    }, 120);
    return () => window.clearTimeout(timer);
  }, [loading, detail]);

  if (loading && !detail && showInitialLoading) {
    return (
      <main className="flex-1 bg-slate-50 dark:bg-slate-950 flex items-center justify-center text-xs text-slate-400 dark:text-slate-500 h-full">
        {tr('正在读取邮件正文...', 'Loading message...')}
      </main>
    );
  }

  if (!detail) {
    return (
      <main className="flex-1 bg-slate-50 dark:bg-slate-950 flex flex-col items-center justify-center text-slate-400 dark:text-slate-500 select-none h-full px-6 text-center">
        <MailOpen className="w-12 h-12 text-slate-300 dark:text-slate-700 mb-3 stroke-[1.2]" />
        <p className="text-sm font-medium text-slate-500 dark:text-slate-400">
          {tr('选择一封邮件查看详情', 'Select a message to read')}
        </p>
        <p className="text-xs text-slate-400 dark:text-slate-500 mt-1">
          {IS_LITE_EDITION
            ? tr(
                '支持富文本排版渲染、验证码提取与附件下载',
                'Rich HTML rendering, instant OTP extraction & attachments'
              )
            : tr(
                '支持富文本安全渲染、原位保留排版翻译中文、验证码提取与附件下载',
                'Safe HTML rendering, layout-preserving translation, OTP extraction & attachments'
              )}
        </p>
        <div className="mt-4 flex flex-wrap items-center justify-center gap-2 text-[11px] text-slate-400 dark:text-slate-500">
          {onOpenPalette ? (
            <button
              type="button"
              onClick={onOpenPalette}
              className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-white dark:bg-slate-900 border border-slate-200/90 dark:border-slate-800 text-slate-500 dark:text-slate-400 hover:text-slate-800 dark:hover:text-slate-200 hover:border-slate-300 dark:hover:border-slate-700 shadow-2xs transition-colors cursor-pointer"
            >
              <kbd className="font-mono text-[10px] px-1 py-[1px] rounded bg-slate-100 dark:bg-slate-800">
                ⌘K
              </kbd>
              <span>{tr('聚光灯全文搜索与快捷指令', 'Spotlight Search & Commands')}</span>
            </button>
          ) : null}
          <span className="hidden sm:inline">
            {tr('Alt+↑/↓ 切换邮件 · Esc 退出', 'Alt+↑/↓ Switch mail · Esc Clear')}
          </span>
        </div>
      </main>
    );
  }

  const downloadableAttachments = detail.attachments.filter((a) => !a.is_inline);
  const effectiveMailDark = resolvedTheme === 'dark' && !forceLightMail;

  const handleCopyCode = async () => {
    if (!detail.otp_code) return;
    await copyText(detail.otp_code);
    setCopiedOTP(true);
    setTimeout(() => setCopiedOTP(false), 1800);
  };

  const handleToggleTranslate = async (force = false) => {
    if (IS_LITE_EDITION) return;
    if (!force && showTranslated) {
      setShowTranslated(false);
      return;
    }
    const readyCached =
      (Boolean(detail.html_body) ? hasTranslatedHTML : Boolean(translatedBody)) ||
      (!detail.html_body && Boolean(translatedSubject));

    if (!force && readyCached) {
      setShowTranslated(true);
      return;
    }

    const reqSeq = ++translateReqSeqRef.current;
    setTranslating(true);
    setTranslateErr('');
    try {
      const res = await api.translateMessage(detail.id, force);
      if (reqSeq !== translateReqSeqRef.current) return;
      setTranslatedSubject(res.translated_subject || '');
      setTranslatedBody(res.translated_body || '');
      setTranslatedHTML(res.translated_html || '');
      setHasTranslatedHTML(Boolean(res.has_translated_html));
      setTransRev((r) => r + 1);
      setShowTranslated(true);
    } catch (e: any) {
      if (reqSeq !== translateReqSeqRef.current) return;
      setTranslateErr(e.message || tr('翻译失败', 'Translation failed'));
    } finally {
      if (reqSeq === translateReqSeqRef.current) {
        setTranslating(false);
      }
    }
  };

  const iframeSrc = buildMailSandboxUrl({
    messageId: detail.id,
    translatedMode: showTranslated ? transMode : 'off',
    transRev,
    dark: effectiveMailDark,
    allowRemoteImages,
  });

  return (
    <main className="flex-1 bg-slate-50 dark:bg-slate-950 flex flex-col min-w-0 h-full safe-area-top safe-area-bottom">
      {/* 顶部工具栏 */}
      <div className="h-14 px-3 md:px-6 bg-white dark:bg-slate-900 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between gap-2 shrink-0">
        <div className="flex items-center gap-1 overflow-x-auto">
          <button
            onClick={onBackMobile}
            className="md:hidden inline-flex items-center gap-1 px-2 py-1.5 rounded-lg text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 shrink-0 cursor-pointer"
          >
            <ArrowLeft className="w-4 h-4" />
            <span>{tr('返回', 'Back')}</span>
          </button>

          <button
            onClick={() => onToggleRead(detail)}
            title={
              detail.is_read
                ? tr('标为未读', 'Mark Unread')
                : tr('标为已读', 'Mark Read')
            }
            className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-medium text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors shrink-0 cursor-pointer"
          >
            {detail.is_read ? (
              <>
                <Mail className="w-3.5 h-3.5" />
                <span className="hidden sm:inline">{tr('标为未读', 'Mark Unread')}</span>
              </>
            ) : (
              <>
                <MailOpen className="w-3.5 h-3.5" />
                <span className="hidden sm:inline">{tr('标为已读', 'Mark Read')}</span>
              </>
            )}
          </button>

          <button
            onClick={() => onToggleStar(detail)}
            title={detail.is_starred ? tr('已星标', 'Starred') : tr('加星标', 'Star')}
            className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-medium text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors shrink-0 cursor-pointer"
          >
            <Star
              className={`w-3.5 h-3.5 ${
                detail.is_starred ? 'fill-amber-400 text-amber-400' : ''
              }`}
            />
            <span className="hidden sm:inline">
              {detail.is_starred ? tr('已星标', 'Starred') : tr('加星标', 'Star')}
            </span>
          </button>

          <button
            onClick={() => onDelete(detail)}
            title={tr('删除', 'Delete')}
            className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-medium text-rose-600 dark:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-500/15 transition-colors shrink-0 cursor-pointer"
          >
            <Trash2 className="w-3.5 h-3.5" />
            <span className="hidden sm:inline">{tr('删除', 'Delete')}</span>
          </button>

          {/* 一键原位富文本翻译切换按钮（仅完整版挂载） */}
          {!IS_LITE_EDITION && (
            <>
              <button
                disabled={translating}
                onClick={() => handleToggleTranslate(false)}
                className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-medium border transition-colors shrink-0 cursor-pointer ${
                  showTranslated
                    ? 'bg-blue-600 text-white border-blue-600'
                    : 'bg-blue-50/70 text-blue-700 border-blue-200 hover:bg-blue-100 dark:bg-blue-500/15 dark:text-blue-300 dark:border-blue-500/30 dark:hover:bg-blue-500/25'
                }`}
              >
                {translating ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <Languages className="w-3.5 h-3.5" />
                )}
                <span>
                  {translating
                    ? tr('正在保留排版翻译...', 'Translating...')
                    : showTranslated
                    ? tr('查看原文', 'Original')
                    : hasTranslatedHTML
                    ? tr('秒看中文', 'Quick Chinese')
                    : tr('译为中文', 'Translate')}
                </span>
              </button>

              {showTranslated && (
                <div className="flex items-center bg-blue-50 dark:bg-blue-950/60 p-0.5 rounded-lg border border-blue-100 dark:border-blue-800/60 shrink-0">
                  <button
                    onClick={() => setTransMode('zh')}
                    className={`px-2 py-1 rounded-md text-xs font-medium transition-colors cursor-pointer ${
                      transMode === 'zh'
                        ? 'bg-white text-blue-700 dark:bg-blue-600 dark:text-white shadow-2xs'
                        : 'text-blue-600/70 hover:text-blue-800 dark:text-blue-300/80 dark:hover:text-blue-200'
                    }`}
                  >
                    {tr('纯译文', 'Translated')}
                  </button>
                  <button
                    onClick={() => setTransMode('bilingual')}
                    className={`px-2 py-1 rounded-md text-xs font-medium transition-colors cursor-pointer ${
                      transMode === 'bilingual'
                        ? 'bg-white text-blue-700 dark:bg-blue-600 dark:text-white shadow-2xs'
                        : 'text-blue-600/70 hover:text-blue-800 dark:text-blue-300/80 dark:hover:text-blue-200'
                    }`}
                  >
                    {tr('双语对照', 'Bilingual')}
                  </button>
                </div>
              )}
            </>
          )}
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          {viewMode === 'html' && (
            <button
              type="button"
              onClick={() => {
                const next = !allowRemoteImages;
                setAllowRemoteImages(next);
                setGlobalAllowRemoteImages(next);
              }}
              title={
                allowRemoteImages
                  ? tr(
                      '当前默认展示图片（点击切换为默认屏蔽图片）',
                      'Default: Show remote images (click to block by default)'
                    )
                  : tr(
                      '当前默认屏蔽图片（点击切换为默认展示图片）',
                      'Default: Block remote images (click to show by default)'
                    )
              }
              className={`inline-flex items-center gap-1 px-2 py-1.5 rounded-lg text-xs font-medium border transition-colors cursor-pointer ${
                allowRemoteImages
                  ? 'text-slate-600 hover:text-slate-900 bg-white hover:bg-slate-50 border-slate-200 dark:text-slate-300 dark:hover:text-white dark:bg-slate-900 dark:hover:bg-slate-800 dark:border-slate-700'
                  : 'text-amber-700 bg-amber-50 border-amber-200 dark:text-amber-300 dark:bg-amber-950/40 dark:border-amber-800/60'
              }`}
            >
              {allowRemoteImages ? (
                <ImageIcon className="w-3.5 h-3.5 text-blue-500" />
              ) : (
                <ShieldCheck className="w-3.5 h-3.5 text-amber-500" />
              )}
              <span className="hidden lg:inline">
                {allowRemoteImages
                  ? tr('展示图片', 'Images On')
                  : tr('屏蔽图片', 'Images Off')}
              </span>
            </button>
          )}

          {/* 原信排版 / 富文本 / 纯文本 三态切换（同步保存为默认偏好） */}
          <div className="flex items-center bg-slate-100 dark:bg-slate-800 p-0.5 rounded-lg">
            <button
              onClick={() => {
                setBodyMode('original');
                setForceLightMail(true);
                setDefaultBodyMode('original');
              }}
              title={tr(
                '原信排版（设为默认原色独立信纸展示）',
                'Original Layout (set as default light paper HTML)'
              )}
              className={`inline-flex items-center gap-1 px-2 py-1 rounded-md text-xs font-medium transition-colors cursor-pointer ${
                bodyMode === 'original'
                  ? 'bg-white text-slate-900 dark:bg-slate-700 dark:text-white shadow-xs'
                  : 'text-slate-500 hover:text-slate-800 dark:text-slate-400 dark:hover:text-slate-200'
              }`}
            >
              <MailOpen className="w-3.5 h-3.5" />
              <span className="hidden sm:inline">
                {tr('原信排版', 'Original')}
              </span>
            </button>
            <button
              onClick={() => {
                setBodyMode('rich');
                setForceLightMail(false);
                setDefaultBodyMode('rich');
              }}
              title={tr(
                '富文本（设为默认自适应深浅色主题富文本）',
                'Rich HTML (set as default theme-adaptive HTML)'
              )}
              className={`inline-flex items-center gap-1 px-2 py-1 rounded-md text-xs font-medium transition-colors cursor-pointer ${
                bodyMode === 'rich'
                  ? 'bg-white text-slate-900 dark:bg-slate-700 dark:text-white shadow-xs'
                  : 'text-slate-500 hover:text-slate-800 dark:text-slate-400 dark:hover:text-slate-200'
              }`}
            >
              <Code2 className="w-3.5 h-3.5" />
              <span className="hidden sm:inline">{tr('富文本', 'Rich')}</span>
            </button>
            <button
              onClick={() => {
                setBodyMode('plain');
                setDefaultBodyMode('plain');
              }}
              title={tr('纯文本（设为默认纯文本展示）', 'Plain Text (set as default)')}
              className={`inline-flex items-center gap-1 px-2 py-1 rounded-md text-xs font-medium transition-colors cursor-pointer ${
                bodyMode === 'plain'
                  ? 'bg-white text-slate-900 dark:bg-slate-700 dark:text-white shadow-xs'
                  : 'text-slate-500 hover:text-slate-800 dark:text-slate-400 dark:hover:text-slate-200'
              }`}
            >
              <FileText className="w-3.5 h-3.5" />
              <span className="hidden sm:inline">{tr('纯文本', 'Plain Text')}</span>
            </button>
          </div>
        </div>
      </div>

      {/* 邮件头部信息卡 */}
      <div className="px-4 md:px-6 py-4 bg-white dark:bg-slate-900 border-b border-slate-200 dark:border-slate-800 shrink-0 space-y-3">
        <div>
          <h1 className="text-base font-semibold text-slate-900 dark:text-slate-100 leading-snug break-words">
            {detail.subject || tr('（无主题）', '(No subject)')}
          </h1>
          {showTranslated && translatedSubject && (
            <div className="mt-1.5 flex items-start justify-between gap-2 text-sm text-blue-900 dark:text-blue-200 bg-blue-50/80 dark:bg-blue-950/50 border border-blue-100 dark:border-blue-800/60 px-3 py-1.5 rounded-lg">
              <div className="flex items-start gap-2 min-w-0">
                <Languages className="w-4 h-4 text-blue-600 dark:text-blue-400 shrink-0 mt-0.5" />
                <span className="font-medium break-words">
                  {translatedSubject}
                </span>
              </div>

              <div className="flex items-center gap-2 shrink-0 text-xs pt-0.5">
                <button
                  disabled={translating}
                  onClick={() => handleToggleTranslate(true)}
                  title={tr('强制重新翻译', 'Force re-translate')}
                  className="inline-flex items-center gap-1 text-blue-700/80 hover:text-blue-800 dark:text-blue-300 dark:hover:text-blue-200 cursor-pointer"
                >
                  <RefreshCw
                    className={`w-3 h-3 ${translating ? 'animate-spin' : ''}`}
                  />
                  <span className="hidden sm:inline">{tr('重译', 'Retry')}</span>
                </button>
              </div>
            </div>
          )}
        </div>

        {translateErr && (
          <div className="px-3 py-2 rounded-lg bg-rose-50 dark:bg-rose-950/50 border border-rose-200 dark:border-rose-800/60 text-xs text-rose-700 dark:text-rose-300">
            {translateErr}
          </div>
        )}

        <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-500 dark:text-slate-400">
          <div className="space-y-0.5 min-w-0">
            <div className="truncate">
              <span className="font-semibold text-slate-800 dark:text-slate-200">
                {detail.from_name || detail.from_address}
              </span>
              {detail.from_name && detail.from_address && (
                <span className="text-slate-400 dark:text-slate-500 ml-1.5">
                  &lt;{detail.from_address}&gt;
                </span>
              )}
            </div>
            <div className="flex flex-wrap items-center gap-2 text-[11px] text-slate-500 dark:text-slate-400">
              <span>
                {tr('收件账号:', 'To:')}{' '}
                <strong className="font-medium text-blue-700 bg-blue-50 dark:text-blue-300 dark:bg-blue-500/15 px-1.5 py-0.5 rounded">
                  {detail.account_email}
                </strong>
                {detail.to_address &&
                  detail.to_address.trim().toLowerCase() !==
                    detail.account_email.trim().toLowerCase() && (
                    <span className="ml-1 text-slate-500 dark:text-slate-400">
                      → {detail.to_address}
                    </span>
                  )}
              </span>
              {detail.mailbox && detail.mailbox.toUpperCase() !== 'INBOX' && (
                <span className="px-1.5 py-0.5 rounded bg-amber-500/15 text-amber-700 dark:text-amber-300 font-medium">
                  {tr(
                    `垃圾箱巡检挽回 (${detail.mailbox})`,
                    `Rescued from Spam (${detail.mailbox})`
                  )}
                </span>
              )}
              {detail.raw_size > 0 && (
                <span className="text-slate-400 dark:text-slate-500">
                  · {tr(`大小 ${formatBytes(detail.raw_size)}`, `Size ${formatBytes(detail.raw_size)}`)}
                </span>
              )}
            </div>
          </div>

          <div className="text-xs text-slate-400 dark:text-slate-500">
            {new Date(detail.received_at).toLocaleString(
              isEn ? 'en-US' : 'zh-CN',
              {
                hour12: false,
              }
            )}
          </div>
        </div>

        {/* 醒目的验证码复制横幅 */}
        {detail.otp_code && (
          <div className="flex items-center justify-between gap-2 px-3.5 py-2.5 rounded-xl bg-emerald-50 dark:bg-emerald-950/45 border border-emerald-200 dark:border-emerald-800/60">
            <div className="flex items-center gap-2.5 min-w-0">
              <div className="w-7 h-7 rounded-lg bg-emerald-600 text-white flex items-center justify-center shrink-0">
                <KeyRound className="w-4 h-4" />
              </div>
              <div className="min-w-0">
                <div className="text-[11px] text-emerald-700 dark:text-emerald-300 font-medium">
                  {tr('自动识别到验证码', 'Verification Code Detected')}
                </div>
                <div className="text-base font-mono font-bold text-emerald-950 dark:text-emerald-100 tracking-wider truncate">
                  {detail.otp_code}
                </div>
              </div>
            </div>

            <button
              onClick={handleCopyCode}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-medium transition-colors shrink-0 cursor-pointer"
            >
              {copiedOTP ? (
                <>
                  <Check className="w-3.5 h-3.5" />
                  <span>{tr('已复制', 'Copied')}</span>
                </>
              ) : (
                <>
                  <Copy className="w-3.5 h-3.5" />
                  <span>{tr('一键复制', 'Copy Code')}</span>
                </>
              )}
            </button>
          </div>
        )}

        {/* 识别到确认/激活链接快捷条 */}
        {detail.verify_url && /^https?:\/\//i.test(detail.verify_url.trim()) && (
          <div className="flex flex-wrap items-center justify-between gap-2 px-3.5 py-2 rounded-xl bg-blue-50/80 dark:bg-blue-950/40 border border-blue-200/80 dark:border-blue-800/60">
            <div className="flex items-center gap-2 min-w-0 text-xs text-blue-800 dark:text-blue-200 font-medium">
              <Link2 className="w-4 h-4 text-blue-600 dark:text-blue-400 shrink-0" />
              <span className="truncate">
                {tr(
                  '自动识别到验证 / 激活确认链接',
                  'Verification / Activation Link Detected'
                )}
              </span>
            </div>
            <div className="flex items-center gap-1.5 shrink-0">
              <a
                href={detail.verify_url}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-blue-600 hover:bg-blue-500 text-white text-xs font-medium"
              >
                <span>{tr('打开确认链接', 'Open Link')}</span>
                <ExternalLink className="w-3 h-3" />
              </a>
              <button
                type="button"
                onClick={async () => {
                  await copyText(detail.verify_url!);
                  setCopiedVerify(true);
                  setTimeout(() => setCopiedVerify(false), 1800);
                }}
                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-white dark:bg-slate-900 border border-blue-200 dark:border-blue-800 text-blue-700 dark:text-blue-300 text-xs font-medium cursor-pointer"
              >
                {copiedVerify ? (
                  <>
                    <Check className="w-3 h-3" />
                    <span>{tr('已复制', 'Copied')}</span>
                  </>
                ) : (
                  <>
                    <Copy className="w-3 h-3" />
                    <span>{tr('复制链接', 'Copy Link')}</span>
                  </>
                )}
              </button>
            </div>
          </div>
        )}

        {/* 附件下载列表 */}
        {downloadableAttachments.length > 0 && (
          <div className="pt-1 flex flex-wrap gap-2">
            {downloadableAttachments.map((att) => (
              <a
                key={att.id}
                href={`/api/messages/${detail.id}/attachments/${att.id}`}
                download={att.filename}
                className="inline-flex items-center gap-2 px-3 py-1.5 rounded-lg bg-slate-100 hover:bg-slate-200/80 dark:bg-slate-800 dark:hover:bg-slate-700 border border-slate-200 dark:border-slate-700 text-xs text-slate-700 dark:text-slate-200 transition-colors"
              >
                <Paperclip className="w-3.5 h-3.5 text-slate-500 dark:text-slate-400 shrink-0" />
                <span className="max-w-[180px] truncate font-medium">
                  {att.filename}
                </span>
                <span className="text-[11px] text-slate-400 dark:text-slate-500">
                  ({att.size > 0 ? formatBytes(att.size) : tr('未知大小', 'Unknown size')})
                </span>
                <Download className="w-3.5 h-3.5 text-blue-600 dark:text-blue-400 shrink-0" />
              </a>
            ))}
          </div>
        )}

        {/* 仅在当前屏蔽外链图片时展示恢复加载提示条 */}
        {viewMode === 'html' && detail.has_remote_images && !allowRemoteImages && (
          <div className="flex items-center justify-between gap-2 px-3 py-1.5 rounded-lg bg-slate-100/80 dark:bg-slate-800/70 border border-slate-200/80 dark:border-slate-700/80 text-xs">
            <div className="flex items-center gap-1.5 text-slate-600 dark:text-slate-300 min-w-0">
              <ShieldCheck className="w-3.5 h-3.5 text-amber-500 shrink-0" />
              <span className="truncate">
                {tr(
                  '已屏蔽本封邮件的外部图片，点击右侧可恢复显示',
                  'External images are blocked for this email'
                )}
              </span>
            </div>
            <button
              type="button"
              onClick={() => setAllowRemoteImages(true)}
              className="shrink-0 inline-flex items-center gap-1 px-2.5 py-1 rounded-md bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:border-blue-500 font-medium cursor-pointer"
            >
              <ImageIcon className="w-3 h-3" />
              <span>{tr('显示图片', 'Load Images')}</span>
            </button>
          </div>
        )}
      </div>

      {/* 正文内容区：「富文本」采用 Shadow DOM 原生同步直渲（零 iframe 零闪白），「原信排版」采用双缓冲隔离沙箱 iframe */}
      <div className="flex-1 p-3 md:p-4 overflow-hidden flex flex-col">
        {(() => {
          const needsBilingualSandbox =
            bodyMode === 'rich' &&
            showTranslated &&
            transMode === 'bilingual' &&
            Boolean(detail.html_body);
          const useOriginalSandbox =
            bodyMode === 'original' || needsBilingualSandbox;

          if (useOriginalSandbox) {
            return (
              <MailSandboxFrame
                frameKey={`${detail.id}-${showTranslated ? transMode : 'orig'}-${transRev}-${
                  effectiveMailDark ? 'dark' : 'light'
                }-${allowRemoteImages ? 'img1' : 'img0'}`}
                title={`message-${detail.id}`}
                src={iframeSrc}
                dark={effectiveMailDark}
              />
            );
          }

          const activeRichHTML =
            bodyMode === 'rich'
              ? showTranslated
                ? translatedHTML || (!translatedBody ? detail.html_body : '')
                : detail.html_body
              : '';

          return (
            <div
              ref={richScrollRef}
              className="w-full flex-1 bg-white dark:bg-slate-900 rounded-xl border border-slate-200 dark:border-slate-800 p-5 overflow-y-auto"
            >
              {activeRichHTML ? (
                <NativeRichMailBody
                  messageId={detail.id}
                  html={activeRichHTML}
                  variant="rich"
                  attachments={detail.attachments}
                  resolvedTheme={resolvedTheme}
                  allowRemoteImages={allowRemoteImages}
                  collapsible={false}
                />
              ) : (
                <pre className="whitespace-pre-wrap break-words font-sans text-sm text-slate-800 dark:text-slate-200 leading-relaxed">
                  {showTranslated
                    ? transMode === 'bilingual' && detail.text_body
                      ? `${detail.text_body}\n\n──────── ${tr('中文译文', 'Translation')} ────────\n\n${translatedBody}`
                      : translatedBody ||
                        tr('（无纯文本译文）', '(No plain-text translation)')
                    : detail.text_body ||
                      tr(
                        '（此邮件无纯文本内容）',
                        '(No plain-text content in this message)'
                      )}
                </pre>
              )}
            </div>
          );
        })()}
      </div>
    </main>
  );
};
