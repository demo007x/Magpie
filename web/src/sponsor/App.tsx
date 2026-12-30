import { useEffect, useState } from "react";
import { ArrowRight, Download, ExternalLink, HeartHandshake, QrCode, Star } from "lucide-react";
import { RELEASES, REPO } from "../data";
import { useSite } from "../i18n";
import { Footer } from "../components/Footer";
import { Reveal } from "../components/Reveal";
import { Section } from "../components/Section";
import { SPONSOR, type SponsorCopy } from "./content";

/** 页头导航：与词典教程页同构（返回首页 + 面包屑 + 语言按钮）。
    语言按钮指向对方语言的 /sponsor/ 真地址 */
function SponsorNav() {
  const [solid, setSolid] = useState(false);
  const { locale, d, setLocale, assetBase, root } = useSite();
  const t = SPONSOR[locale];
  const nextHref = locale === "zh" ? `${root}en/sponsor/` : `${root}sponsor/`;
  const homeHref = root || "./";

  const softSwitch = (e: React.MouseEvent<HTMLAnchorElement>) => {
    e.preventDefault();
    setLocale(locale === "zh" ? "en" : "zh");
    history.pushState({}, "", nextHref + window.location.hash);
  };

  useEffect(() => {
    const onScroll = () => setSolid(window.scrollY > 12);
    onScroll();
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => window.removeEventListener("scroll", onScroll);
  }, []);

  return (
    <header
      className={`fixed inset-x-0 top-0 z-50 transition-colors duration-300 ${
        solid ? "border-b border-line bg-bg/85 backdrop-blur-xl" : "border-b border-transparent"
      }`}
    >
      <nav className="mx-auto flex h-16 w-full max-w-6xl items-center gap-6 px-6">
        <a href={homeHref} className="flex shrink-0 items-center gap-2.5">
          <img src={`${assetBase}app-icon.png`} alt="" className="h-7 w-7 rounded-[7px]" />
          <span className="text-[15px] font-semibold tracking-tight">拾趣</span>
          <span className="text-[13px] text-mute">Magpie</span>
        </a>

        <div className="hidden min-w-0 flex-1 items-center gap-2 text-[13px] sm:flex">
          <a href={homeHref} className="text-mute transition-colors hover:text-ink">
            {t.nav.home}
          </a>
          <span className="text-mute-faint">/</span>
          <span className="truncate text-ink/85">{t.nav.crumb}</span>
        </div>

        <div className="flex shrink-0 items-center justify-end gap-2">
          <a
            href={nextHref}
            onClick={softSwitch}
            title={locale === "zh" ? "Switch to English" : "切换到中文"}
            className="w-12 rounded-lg px-2 py-2 text-center text-[13px] font-medium text-mute transition-colors hover:text-ink"
          >
            {locale === "zh" ? "EN" : "中文"}
          </a>
          <a
            href={RELEASES}
            target="_blank"
            rel="noreferrer"
            className="flex min-w-[112px] items-center justify-center gap-1.5 rounded-lg bg-ink px-3.5 py-2 text-[13px] font-medium text-bg transition-opacity hover:opacity-85"
          >
            <Download size={14} strokeWidth={2} />
            {d.nav.download}
          </a>
        </div>
      </nav>
    </header>
  );
}

const OTHER_ICONS = [Star, HeartHandshake, QrCode];

/** 打赏码卡：两码并排，图按原始宽高比渲染（width 属性占位防加载跳动）。
    路径经 assetBase（相对站点根）：SSR 渲染出 ./pay/…，预渲染按深度改写
    ../ 前缀，与客户端 PROD 构建的取值一致（en 深页 ../../pay/…） */
function CodeCards({ items, assetBase }: { items: SponsorCopy["codes"]["items"]; assetBase: string }) {
  return (
    <div className="grid gap-6 sm:grid-cols-2 sm:max-w-xl mx-auto">
      {items.map((c, idx) => (
        <Reveal key={c.file} delay={idx * 0.06}>
          <div className="lift flex h-full flex-col items-center rounded-2xl border border-line bg-panel p-6">
            <img
              src={`${assetBase}pay/${c.file}`}
              alt={c.label}
              width={c.w}
              height={c.h}
              loading="lazy"
              className="w-48 rounded-xl border border-line"
            />
            <p className="mt-4 text-[15px] font-semibold tracking-tight">{c.label}</p>
            <p className="mt-1 text-[12.5px] text-mute-soft">{c.note}</p>
          </div>
        </Reveal>
      ))}
    </div>
  );
}

export function SponsorApp() {
  const { locale, root, assetBase } = useSite();
  const t = SPONSOR[locale];
  const homeHref = root || "./";

  return (
    <div className="min-h-screen bg-bg text-ink">
      <SponsorNav />

      {/* Hero */}
      <section className="mx-auto w-full max-w-6xl px-6 pt-32 pb-10 sm:pt-40">
        <Reveal>
          <p className="text-xs font-medium tracking-[0.18em] text-accent uppercase">
            {t.hero.badge}
          </p>
        </Reveal>
        <Reveal delay={0.06}>
          <h1 className="mt-4 max-w-3xl text-4xl leading-tight font-semibold tracking-tight text-balance sm:text-[3.2rem]">
            {t.hero.h1a}
            <span className="text-accent">{t.hero.h1b}</span>
          </h1>
        </Reveal>
        <Reveal delay={0.12}>
          <p className="mt-5 max-w-2xl text-[1.05rem] leading-relaxed text-mute">{t.hero.lead}</p>
        </Reveal>
      </section>

      {/* 扫码打赏 */}
      <Section id="codes" eyebrow={t.codes.eyebrow} title={t.codes.title} lead={t.codes.lead}>
        <CodeCards items={t.codes.items} assetBase={assetBase} />
        <Reveal delay={0.1}>
          <p className="mx-auto mt-6 max-w-xl text-center text-[12.5px] leading-relaxed text-mute-soft">
            {t.codes.note}
          </p>
        </Reveal>
      </Section>

      {/* 其他支持方式 */}
      <Section id="other" eyebrow={t.other.eyebrow} title={t.other.title} lead={t.other.lead}>
        <div className="grid gap-4 sm:grid-cols-3">
          {t.other.items.map((it, idx) => {
            const Icon = OTHER_ICONS[idx % OTHER_ICONS.length];
            return (
              <Reveal key={it.title} delay={idx * 0.05} className="h-full">
                <a
                  href={idx === 0 ? REPO : idx === 1 ? `${homeHref}#faq` : REPO}
                  target={idx === 1 ? undefined : "_blank"}
                  rel={idx === 1 ? undefined : "noreferrer"}
                  className="lift block h-full rounded-2xl border border-line bg-panel p-6 transition-colors hover:border-accent-line"
                >
                  <div className="flex items-center justify-between">
                    <div className="flex h-9 w-9 items-center justify-center rounded-lg border border-line bg-fill">
                      <Icon size={16} strokeWidth={1.9} className="text-accent" />
                    </div>
                    {idx !== 1 && (
                      <ExternalLink size={13} strokeWidth={1.9} className="text-mute-faint" />
                    )}
                  </div>
                  <h3 className="mt-4 text-[15px] font-semibold tracking-tight">{it.title}</h3>
                  <p className="mt-2 text-[13.5px] leading-relaxed text-mute">{it.desc}</p>
                </a>
              </Reveal>
            );
          })}
        </div>
      </Section>

      {/* 结尾 CTA */}
      <section className="mx-auto w-full max-w-6xl px-6 pb-20">
        <Reveal>
          <div className="lift rounded-3xl border border-line bg-panel p-8 text-center sm:p-12">
            <h2 className="text-2xl font-semibold tracking-tight text-balance sm:text-3xl">
              {t.cta.title}
            </h2>
            <p className="mx-auto mt-3 max-w-xl text-[14.5px] leading-relaxed text-mute">
              {t.cta.lead}
            </p>
            <div className="mt-7 flex flex-wrap items-center justify-center gap-4">
              <a
                href={`${homeHref}#download`}
                className="flex items-center gap-2 rounded-xl bg-ink px-5 py-3 text-[15px] font-medium text-bg transition-opacity hover:opacity-85"
              >
                <Download size={16} strokeWidth={2} />
                {t.cta.button}
              </a>
              <a
                href={homeHref}
                className="inline-flex items-center gap-1.5 text-[13.5px] text-mute transition-colors hover:text-ink"
              >
                {t.cta.guide}
                <ArrowRight size={13} strokeWidth={2} />
              </a>
            </div>
          </div>
        </Reveal>
      </section>

      <Footer />
    </div>
  );
}
