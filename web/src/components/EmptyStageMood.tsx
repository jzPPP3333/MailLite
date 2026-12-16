import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Archive,
  CloudSun,
  Folder,
  MailOpen,
  MessageSquare,
  Moon,
  Radio,
  Sun,
  Sunrise,
  Sunset,
} from 'lucide-react';
import { useEmptyMoodPrefs } from '../hooks/useEmptyMoodPrefs';
import { usePrivacyMask } from '../hooks/usePrivacyMask';
import { useI18n } from '../i18n';
import {
  AMBIENT_QUOTES,
  BREATHE_SESSION_TOTAL_MS,
  POSTMARK_VARIANTS,
  buildCompanionBubbles,
  buildInboxMoodLine,
  buildPostmarkDateMeta,
  formatClockHHMM,
  getPeriodCopy,
  pickRandomEmptyMoodScene,
  resolveBreathPhase,
  resolveDayPeriod,
  type DayPeriod,
  type EmptyMoodScene,
} from '../utils/emptyMood';

export interface EmptyStageMoodProps {
  variant: 'classic' | 'tg';
  unreadCount?: number;
  accountCount?: number;
  tgViewMode?: 'sender' | 'channel';
  tgViewingArchived?: boolean;
  tgCustomFolderName?: string;
  tgScopedAccountLabel?: string;
  onOpenPalette?: () => void;
}

// 模块级记录上次展示的场景，每次重新回到空态时避开连撞
let lastDisplayedMoodScene: EmptyMoodScene | null = null;

function pickNextSceneForMount(): EmptyMoodScene {
  const picked = pickRandomEmptyMoodScene(lastDisplayedMoodScene);
  lastDisplayedMoodScene = picked;
  return picked;
}

const PeriodIcon: React.FC<{ period: DayPeriod; className?: string }> = ({
  period,
  className = 'w-[22px] h-[22px]',
}) => {
  switch (period) {
    case 'dawn':
      return <Sunrise className={className} strokeWidth={1.6} />;
    case 'morning':
      return <Sun className={className} strokeWidth={1.6} />;
    case 'afternoon':
      return <CloudSun className={className} strokeWidth={1.6} />;
    case 'evening':
      return <Sunset className={className} strokeWidth={1.6} />;
    case 'lateNight':
    default:
      return <Moon className={className} strokeWidth={1.6} />;
  }
};

/**
 * 经典三栏（/）与 TeleMail（/tg）共用的未打开邮件空态组件（布局 A）：
 * - 上半主视觉区采用光学居中（微上移）与舒展留白，彻底与工具快捷键解耦
 * - 下方快捷栏自然沉底（Flex 分层，矮窗口下绝不与主视觉重叠）
 * - 默认在 4 种克制情绪场景间无重复随机轮换；隐私屏蔽开启时自动脱敏数字与名称
 */
export const EmptyStageMood: React.FC<EmptyStageMoodProps> = ({
  variant,
  unreadCount,
  accountCount,
  tgViewMode,
  tgViewingArchived,
  tgCustomFolderName,
  tgScopedAccountLabel,
  onOpenPalette,
}) => {
  const { isEn, tr } = useI18n();
  const { enabled: moodEnabled } = useEmptyMoodPrefs();
  const { enabled: privacyMasked } = usePrivacyMask();

  const [scene] = useState<EmptyMoodScene>(() => pickNextSceneForMount());
  const [now, setNow] = useState<Date>(() => new Date());

  const [quoteIndex, setQuoteIndex] = useState<number>(() =>
    Math.floor(Math.random() * AMBIENT_QUOTES.length)
  );
  const [stampIndex, setStampIndex] = useState<number>(() =>
    Math.floor(Math.random() * POSTMARK_VARIANTS.length)
  );
  const [stampPulseKey, setStampPulseKey] = useState(0);
  const [petBubbleIndex, setPetBubbleIndex] = useState(0);
  const [petBounceKey, setPetBounceKey] = useState(0);

  const [breatheActive, setBreatheActive] = useState(false);
  const [breatheElapsedMs, setBreatheElapsedMs] = useState(0);
  const breatheStartRef = useRef<number>(0);

  // 分钟级精准对齐刷新时钟
  useEffect(() => {
    if (!moodEnabled) return;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const scheduleNextMinute = () => {
      const msUntilNextMinute = Math.max(500, 60_000 - (Date.now() % 60_000) + 50);
      timer = setTimeout(() => {
        setNow(new Date());
        scheduleNextMinute();
      }, msUntilNextMinute);
    };
    scheduleNextMinute();
    return () => {
      if (timer) clearTimeout(timer);
    };
  }, [moodEnabled]);

  // 15 秒呼吸引导（仅轻点表盘时启动，随时可再次点击中止）
  useEffect(() => {
    if (!breatheActive) return;
    breatheStartRef.current = Date.now();
    setBreatheElapsedMs(0);

    let finishTimer: ReturnType<typeof setTimeout> | null = null;
    const interval = setInterval(() => {
      const elapsed = Date.now() - breatheStartRef.current;
      setBreatheElapsedMs(elapsed);
      if (elapsed >= BREATHE_SESSION_TOTAL_MS) {
        clearInterval(interval);
        finishTimer = setTimeout(() => {
          setBreatheActive(false);
          setBreatheElapsedMs(0);
        }, 2400);
      }
    }, 200);

    return () => {
      clearInterval(interval);
      if (finishTimer) clearTimeout(finishTimer);
    };
  }, [breatheActive]);

  const period = resolveDayPeriod(now.getHours());
  const periodCopy = getPeriodCopy(period);
  const clockText = formatClockHHMM(now);

  const inboxLine = useMemo(
    () =>
      buildInboxMoodLine({
        unreadCount,
        accountCount,
        privacyMasked,
        isEn,
        tgViewMode: variant === 'tg' ? tgViewMode : undefined,
        tgViewingArchived: variant === 'tg' ? tgViewingArchived : undefined,
        tgCustomFolderName: variant === 'tg' ? tgCustomFolderName : undefined,
        tgScopedAccountLabel: variant === 'tg' ? tgScopedAccountLabel : undefined,
      }),
    [
      unreadCount,
      accountCount,
      privacyMasked,
      isEn,
      variant,
      tgViewMode,
      tgViewingArchived,
      tgCustomFolderName,
      tgScopedAccountLabel,
    ]
  );

  const postmarkMeta = useMemo(() => buildPostmarkDateMeta(now), [now]);
  const companionBubbles = useMemo(
    () =>
      buildCompanionBubbles({
        period,
        unreadCount,
        accountCount,
        privacyMasked,
        isEn,
      }),
    [period, unreadCount, accountCount, privacyMasked, isEn]
  );

  const breathInfo = resolveBreathPhase(breatheElapsedMs, breatheActive);

  // 沉底快捷栏：与主视觉彻底分层，严格保留经典三栏与 TeleMail 各自原版形态
  const renderDockedFooter = () => {
    if (variant === 'tg') {
      const tailText =
        tgViewMode === 'channel'
          ? tr('Alt+↑/↓ 切换频道', 'Alt+↑/↓ Switch Channel')
          : tr(
              'Alt+↑/↓ 快速切换对话 · Alt+I 联系人信息侧栏',
              'Alt+↑/↓ Switch Chat · Alt+I Contact Info'
            );

      return (
        <footer className="shrink-0 w-full pt-2 pb-[calc(1.25rem+env(safe-area-inset-bottom,0px))] flex items-center justify-center">
          <div className="tg-empty-footer-dock flex flex-wrap items-center justify-center gap-x-2 gap-y-1 text-[11.5px] text-[#86868b]/90 dark:text-tg-faint">
            {onOpenPalette ? (
              <button
                type="button"
                onClick={onOpenPalette}
                className="hover:text-[#1d1d1f] dark:hover:text-tg-muted transition-colors cursor-pointer"
              >
                {tr('⌘K 聚光灯全文检索', '⌘K Spotlight Search')}
              </button>
            ) : (
              <span>{tr('⌘K 聚光灯全文检索', '⌘K Spotlight Search')}</span>
            )}
            <span className="hidden sm:inline opacity-55">·</span>
            <span className="hidden sm:inline">{tailText}</span>
          </div>
        </footer>
      );
    }

    return (
      <footer className="shrink-0 w-full pt-2 pb-5 flex flex-wrap items-center justify-center gap-2.5 text-[11px] text-slate-400/90 dark:text-tg-faint">
        {onOpenPalette ? (
          <button
            type="button"
            onClick={onOpenPalette}
            className="classic-outline-chip inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-white dark:bg-tg-panel/85 border border-slate-200/90 dark:border-white/[0.08] text-slate-500 dark:text-tg-subtle hover:text-slate-800 dark:hover:text-tg-text hover:border-slate-300 dark:hover:bg-tg-panel-alt shadow-2xs transition-colors cursor-pointer"
          >
            <kbd className="font-mono text-[10px] px-1 py-[1px] rounded bg-slate-100 dark:bg-tg-input text-slate-500 dark:text-tg-muted">
              ⌘K
            </kbd>
            <span>{tr('聚光灯全文搜索与快捷指令', 'Spotlight Search & Commands')}</span>
          </button>
        ) : null}
        <span className="hidden sm:inline">
          {tr(
            'C 写信 · R 回复 · J/K 切换 · # 删除',
            'C Compose · R Reply · J/K Navigate · # Delete'
          )}
        </span>
      </footer>
    );
  };

  // 中央主视觉外壳：TeleMail 壁纸模式下仅包裹中央核心块，保持通透精致
  const centerCardCls = `${
    variant === 'tg' ? 'tg-empty-stage-card' : ''
  } mood-stage-enter flex flex-col items-center text-center max-w-[420px]`;

  const renderCenterContent = () => {
    // 1. 外观设置关闭「空态情绪陪伴」时，保留原生极简静默提示
    if (!moodEnabled) {
      if (variant === 'tg') {
        const emptyIcon =
          tgViewMode === 'channel' ? (
            <Radio className="w-5 h-5" />
          ) : tgViewingArchived ? (
            <Archive className="w-5 h-5" />
          ) : tgCustomFolderName && !privacyMasked ? (
            <Folder className="w-5 h-5" />
          ) : (
            <MessageSquare className="w-5 h-5" />
          );

        const emptyTitle = privacyMasked
          ? tr('在左侧选择一个对话开始阅读', 'Select a conversation on the left')
          : tgViewMode === 'channel'
          ? tr('在左侧选择一个邮箱频道', 'Select a mailbox channel on the left')
          : tgViewingArchived
          ? tr('在左侧选择一个已归档会话', 'Select an archived conversation on the left')
          : tgCustomFolderName
          ? tr(
              `在左侧选择「${tgCustomFolderName}」中的对话`,
              `Select a conversation in "${tgCustomFolderName}"`
            )
          : tgScopedAccountLabel
          ? tr(
              `在左侧选择「${tgScopedAccountLabel}」下的对话`,
              `Select a conversation in ${tgScopedAccountLabel}`
            )
          : tr('在左侧选择一个联系人或订阅对话', 'Select a conversation on the left to start reading');

        return (
          <div className={centerCardCls}>
            <div className="w-12 h-12 rounded-2xl bg-[#f6f6f8] dark:bg-tg-bubble-in border border-black/[0.06] dark:border-white/[0.08] flex items-center justify-center text-tg-accent dark:text-tg-accent-soft mb-4">
              {emptyIcon}
            </div>
            <div className="text-[15px] font-medium text-[#1d1d1f] dark:text-[#e5e5ea]">
              {emptyTitle}
            </div>
          </div>
        );
      }

      return (
        <div className={centerCardCls}>
          <div className="classic-empty-badge w-12 h-12 rounded-2xl bg-[#f6f6f8] dark:bg-tg-bubble-in border border-black/[0.06] dark:border-white/[0.08] flex items-center justify-center text-tg-accent dark:text-tg-accent-soft mb-4">
            <MailOpen className="w-5 h-5" />
          </div>
          <p className="text-[15px] font-medium text-[#1d1d1f] dark:text-[#e5e5ea]">
            {tr('选择一封邮件查看详情', 'Select a message to read')}
          </p>
          <p className="text-[12.5px] text-[#86868b] dark:text-[#7c7c82] mt-2">
            {tr(
              '支持富文本安全渲染、原位保留排版翻译、收发回信与附件轻预览',
              'Safe HTML rendering, layout-preserving translation, quick reply & attachment preview'
            )}
          </p>
        </div>
      );
    }

    // ===================== 方案 A：时光微语 =====================
    if (scene === 'ambient') {
      const activeQuote = AMBIENT_QUOTES[quoteIndex % AMBIENT_QUOTES.length];
      const cycleQuote = () => {
        setQuoteIndex((prev) => (prev + 1) % AMBIENT_QUOTES.length);
      };

      return (
        <div data-mood-scene="ambient" className={centerCardCls}>
          <button
            type="button"
            onClick={cycleQuote}
            aria-label={tr(periodCopy.tagZh, periodCopy.tagEn)}
            className="classic-empty-badge w-[54px] h-[54px] rounded-[18px] bg-[#f6f6f8] dark:bg-tg-bubble-in/85 border border-black/[0.06] dark:border-white/[0.08] flex items-center justify-center text-tg-accent dark:text-tg-accent-soft mb-5 transition-transform duration-150 active:scale-[0.95] cursor-pointer"
          >
            <PeriodIcon period={period} />
          </button>

          <p className="text-[15.5px] font-medium tracking-[0.01em] text-[#1d1d1f] dark:text-[#e5e5ea]">
            {tr(periodCopy.greetingZh, periodCopy.greetingEn)}
          </p>

          <p
            onClick={cycleQuote}
            className="mt-2.5 text-[12.5px] leading-[1.7] text-[#86868b] dark:text-[#7c7c82] max-w-[340px] cursor-pointer hover:text-[#52525b] dark:hover:text-tg-muted transition-colors"
          >
            {tr(activeQuote.zh, activeQuote.en)}
          </p>
        </div>
      );
    }

    // ===================== 方案 B：素雅邮戳 =====================
    if (scene === 'postmark') {
      const activeStamp = POSTMARK_VARIANTS[stampIndex % POSTMARK_VARIANTS.length];
      const poemLines = isEn ? activeStamp.poemEn : activeStamp.poemZh;

      const cycleStamp = () => {
        setStampIndex((prev) => (prev + 1) % POSTMARK_VARIANTS.length);
        setStampPulseKey((k) => k + 1);
      };

      return (
        <div data-mood-scene="postmark" className={centerCardCls}>
          <button
            key={stampPulseKey}
            type="button"
            onClick={cycleStamp}
            aria-label={tr('当日邮戳', 'Daily postmark')}
            className="mood-postmark-stamp w-[64px] h-[64px] rounded-full border border-dashed border-tg-accent/35 dark:border-tg-accent-soft/35 bg-[#f6f6f8]/75 dark:bg-white/[0.025] text-tg-accent dark:text-tg-accent-soft flex items-center justify-center -rotate-10 mb-5 transition-transform duration-150 hover:-rotate-6 active:scale-[0.93] cursor-pointer"
          >
            <div className="w-[50px] h-[50px] rounded-full border border-current/25 flex flex-col items-center justify-center leading-none gap-[2.5px]">
              <span className="font-mono text-[7.5px] tracking-[0.09em] opacity-85">
                {activeStamp.topLabel}
              </span>
              <span className="text-[13px] font-semibold tabular-nums">
                {postmarkMeta.dayNum}
              </span>
              <span className="font-mono text-[7.5px] tracking-[0.09em] opacity-80">
                {postmarkMeta.monthShort}
              </span>
            </div>
          </button>

          <p className="mood-serif-poem text-[15.5px] leading-[1.78] font-normal text-[#1d1d1f] dark:text-[#e5e5ea] max-w-[330px]">
            {poemLines[0]}
            <br />
            {poemLines[1]}
          </p>

          <p className="mt-2.5 text-[12px] text-[#86868b] dark:text-[#7c7c82] tabular-nums">
            {postmarkMeta.monthShort} {postmarkMeta.dayNum} · {clockText} · {inboxLine.badgePill}
          </p>
        </div>
      );
    }

    // ===================== 方案 C：守信小猫 =====================
    if (scene === 'companion') {
      const activeBubble =
        companionBubbles[petBubbleIndex % companionBubbles.length];
      const isSleepy = period === 'lateNight';
      const isInboxZero = !privacyMasked && (accountCount ?? 0) > 0 && unreadCount === 0;

      const handlePetTap = () => {
        setPetBubbleIndex((prev) => (prev + 1) % companionBubbles.length);
        setPetBounceKey((k) => k + 1);
      };

      return (
        <div data-mood-scene="companion" className={centerCardCls}>
          <button
            key={petBounceKey}
            type="button"
            onClick={handlePetTap}
            aria-label={tr('守信小猫', 'Quiet inbox cat')}
            className="relative w-[96px] h-[76px] flex items-center justify-center mb-4 cursor-pointer focus:outline-none group"
          >
            <svg
              width="92"
              height="74"
              viewBox="0 0 96 76"
              fill="none"
              className="mood-pet-float transition-transform duration-150 group-active:scale-[0.94]"
            >
              {/* 小信封 */}
              <rect
                x="54"
                y="46"
                width="24"
                height="16"
                rx="3"
                className="fill-[#f6f6f8] dark:fill-tg-bubble-in stroke-tg-accent/70 dark:stroke-tg-accent-soft/75"
                strokeWidth="1.5"
              />
              <path
                d="M56 48.5L66 55.5L76 48.5"
                className="stroke-tg-accent/70 dark:stroke-tg-accent-soft/75"
                strokeWidth="1.35"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
              {/* 极简圆润小猫轮廓 */}
              <path
                d="M22 57C22 42 29 33 41 33C50.5 33 56.5 39.5 56.5 51V59C56.5 61 54.8 62.5 52.8 62.5H26C23.8 62.5 22 60.8 22 58.6V57Z"
                className="fill-[#f6f6f8] dark:fill-tg-bubble-in stroke-black/[0.16] dark:stroke-white/[0.20]"
                strokeWidth="1.5"
              />
              {/* 双耳 */}
              <path
                d="M27 35L24.5 23L35 30.5"
                className="fill-[#f6f6f8] dark:fill-tg-bubble-in stroke-black/[0.16] dark:stroke-white/[0.20]"
                strokeWidth="1.5"
                strokeLinejoin="round"
              />
              <path
                d="M46 34L49.5 23L40 30.5"
                className="fill-[#f6f6f8] dark:fill-tg-bubble-in stroke-black/[0.16] dark:stroke-white/[0.20]"
                strokeWidth="1.5"
                strokeLinejoin="round"
              />
              {/* 眼神 */}
              {isSleepy || isInboxZero ? (
                <>
                  <path
                    d="M31 43C32.1 41.6 34 41.6 35.1 43"
                    className="stroke-[#1d1d1f]/75 dark:stroke-tg-text/80"
                    strokeWidth="1.55"
                    strokeLinecap="round"
                  />
                  <path
                    d="M41 43C42.1 41.6 44 41.6 45.1 43"
                    className="stroke-[#1d1d1f]/75 dark:stroke-tg-text/80"
                    strokeWidth="1.55"
                    strokeLinecap="round"
                  />
                </>
              ) : (
                <>
                  <circle cx="33" cy="42.5" r="1.7" className="fill-[#1d1d1f]/75 dark:fill-tg-text/80" />
                  <circle cx="43" cy="42.5" r="1.7" className="fill-[#1d1d1f]/75 dark:fill-tg-text/80" />
                </>
              )}
              {/* 小鼻尖与胡须 */}
              <circle cx="38" cy="46.2" r="1.15" className="fill-tg-accent dark:fill-tg-accent-soft" />
              <path
                d="M25.5 46H20.5M26 48.8H21.5M50 46H54.5M49.5 48.8H54"
                className="stroke-black/[0.14] dark:stroke-white/[0.18]"
                strokeWidth="1.15"
                strokeLinecap="round"
              />
              {/* 卷尾 */}
              <path
                d="M22 57C15 57 13.5 50 17 45.5"
                className="stroke-black/[0.16] dark:stroke-white/[0.20]"
                strokeWidth="1.5"
                strokeLinecap="round"
              />
              {isSleepy ? (
                <g className="mood-sleep-zzz">
                  <text
                    x="57"
                    y="27"
                    className="fill-tg-accent/65 dark:fill-tg-accent-soft/70"
                    fontSize="9.5"
                    fontFamily="ui-monospace, SFMono-Regular, Menlo, monospace"
                  >
                    z
                  </text>
                  <text
                    x="64.5"
                    y="20.5"
                    className="fill-tg-accent/40 dark:fill-tg-accent-soft/45"
                    fontSize="7.5"
                    fontFamily="ui-monospace, SFMono-Regular, Menlo, monospace"
                  >
                    z
                  </text>
                </g>
              ) : null}
            </svg>
          </button>

          <p className="text-[15.5px] font-medium tracking-[0.01em] text-[#1d1d1f] dark:text-[#e5e5ea]">
            {activeBubble}
          </p>

          <p className="mt-2 text-[12.5px] text-[#86868b] dark:text-[#7c7c82]">
            {variant === 'tg' &&
            (tgViewMode === 'channel' ||
              tgViewingArchived ||
              tgCustomFolderName ||
              tgScopedAccountLabel)
              ? inboxLine.text
              : tr(
                  '挑一封想看的慢慢来，其余的先放着就好',
                  'Open whichever feels right — the rest can wait'
                )}
          </p>
        </div>
      );
    }

    // ===================== 方案 D：静谧时钟（双细环舒展比例，轻点表盘可呼吸 15s） =====================
    const toggleBreathe = () => {
      setBreatheActive((prev) => {
        if (prev) {
          setBreatheElapsedMs(0);
          return false;
        }
        return true;
      });
    };

    return (
      <div data-mood-scene="breathe" className={centerCardCls}>
        <button
          type="button"
          onClick={toggleBreathe}
          aria-pressed={breatheActive}
          aria-label={tr('轻点表盘跟随呼吸 15 秒', 'Click dial for a 15-second breath')}
          className="relative w-[132px] h-[132px] flex items-center justify-center mb-6 cursor-pointer focus:outline-none group"
        >
          {/* 外圈极细光环 */}
          <span
            aria-hidden="true"
            style={{
              transform: `scale(${breathInfo.ringScale})`,
              transition: breatheActive
                ? 'transform 3.4s cubic-bezier(0.22, 1, 0.36, 1)'
                : 'transform 0.45s ease-out',
            }}
            className={`mood-dial-outer absolute inset-0 rounded-full border border-black/[0.08] dark:border-white/[0.09] group-hover:border-tg-accent/35 dark:group-hover:border-tg-accent-soft/35 transition-colors ${
              breatheActive ? '' : 'mood-breathe-idle'
            }`}
          />
          {/* 内圈发丝细线，增加精工表盘层次 */}
          <span
            aria-hidden="true"
            className="absolute inset-[9px] rounded-full border border-black/[0.04] dark:border-white/[0.045] pointer-events-none"
          />
          <span className="relative z-10 flex flex-col items-center">
            <span className="text-[32px] font-extralight tracking-[-0.025em] text-[#1d1d1f] dark:text-tg-text tabular-nums leading-none">
              {clockText}
            </span>
            <span className="mt-2 text-[10.5px] tracking-[0.14em] text-tg-accent/85 dark:text-tg-accent-bright/85 font-medium">
              {breatheActive
                ? tr(breathInfo.labelZh, breathInfo.labelEn)
                : tr(periodCopy.tagZh, periodCopy.tagEn)}
            </span>
          </span>
        </button>

        <p className="text-[15.5px] font-medium tracking-[0.01em] text-[#1d1d1f] dark:text-[#e5e5ea]">
          {tr(periodCopy.breatheTitleZh, periodCopy.breatheTitleEn)}
        </p>

        <p className="mt-2 text-[12.5px] text-[#86868b] dark:text-[#7c7c82]">
          {breatheActive && breathInfo.phase !== 'done'
            ? tr(
                `跟随圆环缓慢呼吸 · 剩余 ${breathInfo.remainingSec} 秒`,
                `Follow the gentle ring · ${breathInfo.remainingSec}s remaining`
              )
            : inboxLine.text}
        </p>
      </div>
    );
  };

  return (
    <div className="relative z-10 w-full flex-1 min-h-0 flex flex-col items-center">
      {/* 光学居中主舞台：微上移 -translate-y-3，矮窗口下靠 flex-1 自动收缩防撞车 */}
      <div className="flex-1 min-h-0 w-full flex flex-col items-center justify-center py-6 -translate-y-2 sm:-translate-y-3">
        {renderCenterContent()}
      </div>

      {/* 底部沉底快捷栏 */}
      {renderDockedFooter()}
    </div>
  );
};
