import { REPO, RELEASES } from "../data";
import { useSite } from "../i18n";

export function Footer() {
  const { d, assetBase, page, root } = useSite();
  return (
    <footer className="border-t border-line">
      <div className="mx-auto flex w-full max-w-6xl flex-col gap-6 px-6 py-10 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex items-center gap-3">
          <img src={`${assetBase}app-icon.png`} alt="" className="h-8 w-8 rounded-[8px]" />
          <div>
            <p className="text-[14px] font-semibold tracking-tight">拾趣 Magpie</p>
            <p className="text-[12.5px] text-mute">{d.footer.tagline}</p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-x-6 gap-y-2 text-[13px] text-mute">
          <a href={REPO} target="_blank" rel="noreferrer" className="transition-colors hover:text-ink">
            GitHub
          </a>
          <a href={RELEASES} target="_blank" rel="noreferrer" className="transition-colors hover:text-ink">
            {d.footer.updates}
          </a>
          {/* 专题互联链接全页显示（主页/翻译/Anki 互链）；下载项在专题页跳回主页下载区 */}
          <a href={`${root}translate/`} className="transition-colors hover:text-ink">
            {d.footer.topic}
          </a>
          <a href={`${root}anki/`} className="transition-colors hover:text-ink">
            {d.footer.anki}
          </a>
          <a href={`${root}dict/`} className="transition-colors hover:text-ink">
            {d.footer.dict}
          </a>
          <a href={`${root}sponsor/`} className="transition-colors hover:text-ink">
            {d.footer.sponsor}
          </a>
          <a href={page === "home" ? "#download" : `${root}#download`} className="transition-colors hover:text-ink">
            {d.footer.download}
          </a>
          <span className="text-mute-soft">© {new Date().getFullYear()} {d.footer.copyright}</span>
        </div>
      </div>
    </footer>
  );
}
