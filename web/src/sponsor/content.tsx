import type { Locale } from "../i18n";

/** 打赏页（/sponsor/）文案：zh 为源，en 对齐翻译。
    语域同 Anki / 词典教程页：客观说明 + 第二人称，不用感叹号与口号式排比。 */

export interface SponsorCopy {
  nav: { crumb: string; home: string };
  hero: { badge: string; h1a: string; h1b: string; lead: string };
  codes: {
    eyebrow: string;
    title: string;
    lead: string;
    items: { file: string; w: number; h: number; label: string; note: string }[];
    note: string;
  };
  other: {
    eyebrow: string;
    title: string;
    lead: string;
    items: { title: string; desc: string }[];
  };
  cta: { title: string; lead: string; button: string; guide: string };
}

const zh: SponsorCopy = {
  nav: { crumb: "打赏", home: "首页" },
  hero: {
    badge: "支持开发 · 打赏",
    h1a: "如果拾趣帮到了你，",
    h1b: "可以请作者喝杯咖啡",
    lead: "拾趣永久免费：内置动作、识图与全部设置项没有付费墙，AI 能力接入的是你自己的模型服务。开发与维护利用业余时间进行，如果它为你的阅读、翻译与笔记节省了时间，可以通过下方二维码打赏，金额随意。",
  },
  codes: {
    eyebrow: "Donate",
    title: "扫码打赏",
    lead: "两种方式任选其一，长按或截图保存二维码即可。",
    items: [
      { file: "wxpay.jpg", w: 1151, h: 1036, label: "微信支付", note: "微信扫一扫" },
      { file: "alipay.png", w: 996, h: 1048, label: "支付宝", note: "支付宝扫一扫" },
    ],
    note: "打赏完全自愿，不与任何功能绑定：打赏与否、金额多少，拾趣的全部能力对所有人一致。",
  },
  other: {
    eyebrow: "Other ways",
    title: "不打赏也能支持",
    lead: "以下几种方式同样直接帮助项目成长。",
    items: [
      { title: "点亮 GitHub Star", desc: "Star 是项目最直接的曝光来源，也让更多有同类需求的人找到拾趣。" },
      { title: "提交反馈与建议", desc: "使用中遇到的问题与期待的功能，通过 GitHub Issues 或站内反馈表单告诉我们。" },
      { title: "分享给需要的人", desc: "向同事、朋友或社群推荐拾趣，或写一篇使用笔记与教程。" },
    ],
  },
  cta: {
    title: "还没有安装拾趣？",
    lead: "下载页提供 macOS 与 Windows 安装包，安装步骤、权限说明与常见问题都在那里。",
    button: "前往下载",
    guide: "回到首页",
  },
};

export const SPONSOR: Record<Locale, SponsorCopy> = { zh, en: { ...zh } };

// en 对齐翻译（结构相同，逐字段覆盖）
SPONSOR.en = {
  nav: { crumb: "Donate", home: "Home" },
  hero: {
    badge: "Support development · Donate",
    h1a: "If Magpie helps you, ",
    h1b: "consider buying the author a coffee",
    lead: "Magpie is free forever: built-in actions, OCR and every setting have no paywall, and AI features run through the model service you configure yourself. Development happens in spare time — if it has saved you time while reading, translating or keeping notes, you can donate via the QR codes below. Any amount helps.",
  },
  codes: {
    eyebrow: "Donate",
    title: "Scan to donate",
    lead: "Either way works — save the QR code or scan it from a second screen.",
    items: [
      { file: "wxpay.jpg", w: 1151, h: 1036, label: "WeChat Pay", note: "Scan with WeChat" },
      { file: "alipay.png", w: 996, h: 1048, label: "Alipay", note: "Scan with Alipay" },
    ],
    note: "Donations are entirely optional and tied to no features: with or without one, every capability of Magpie is the same for everyone.",
  },
  other: {
    eyebrow: "Other ways",
    title: "Support without donating",
    lead: "These help the project just as directly.",
    items: [
      { title: "Star on GitHub", desc: "Stars are the most direct source of exposure and help people with the same needs find Magpie." },
      { title: "Report issues and ideas", desc: "Problems you hit and features you miss reach us through GitHub Issues or the in-app feedback form." },
      { title: "Spread the word", desc: "Recommend Magpie to colleagues, friends or communities, or write a note or tutorial about how you use it." },
    ],
  },
  cta: {
    title: "Haven't installed Magpie yet?",
    lead: "The download page has macOS and Windows packages, along with installation steps, permission notes and FAQ.",
    button: "Go to download",
    guide: "Back to home",
  },
};
