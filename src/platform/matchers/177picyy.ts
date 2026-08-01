/**
 * ============================================================================
 * 177picyy.com (177漫畫) 站点适配器（matcher / platform）
 * ============================================================================
 *
 * 本文件是 Comic Looms 的「新站点适配」范例之一。一个 matcher 只需要实现
 * 3 个抽象方法（见 BaseMatcher），并在文件末尾用 ADAPTER.addSetup 注册，
 * 新建文件即为自动加载（main.ts 通过 import.meta.glob 全部 eager 加载），
 * 无需修改任何中央注册表或 main.ts。
 *
 * --------------------------------------------------------------------------
 * 站点结构特征（决定抓取策略）
 * --------------------------------------------------------------------------
 *  - 站点由 WordPress 搭建，漫画正文图片位于 `.entry-content` 容器内的 <img>。
 *  - 阅读页使用 WordPress 的 `<!--nextpage-->` 分页机制：
 *      第 1 页：https://www.177picyy.com/html/YYYY/MM/<id>.html  （末尾无 /N/）
 *      第 N 页：https://www.177picyy.com/html/YYYY/MM/<id>.html/N/
 *    页面底部有 `.page-links` 分页控件，链接形如 /N/。
 *  - 图片懒加载（Lazy Load 插件）：
 *      未加载的图：真实地址藏在自定义属性 `data-lazy-src` 里；
 *      已加载的图：真实地址在 `src` 里（插件加载后会把 data-lazy-src 同步到 src）。
 *      所有漫画原图都在 CDN 域名 http://img.177picyy.com/uploads/... 之下。
 *  - 关键：漫画图本身即原图（约 1000px 宽），缩略图与原图是同一地址，
 *    因此不必再进入大图页二次解析，抓取成本很低。
 *
 * --------------------------------------------------------------------------
 * 泛型 P 的选择（页面源类型）
 * --------------------------------------------------------------------------
 * 本项目用泛型 P 表示「每页的数据源」类型。常见形态有：
 *   Document  —— 直接解析 DOM（本文件采用）
 *   string    —— 产出下一页 URL，下一阶段再自行 fetch（适合 ajax 翻页）
 *   JSON 类型 —— fetch().json() 直接得到结构化数据（适合有 API 的站点）
 * 这里选用 Document：每页 fetch 回 HTML 字符串后用 DOMParser 解析即可。
 *
 * --------------------------------------------------------------------------
 * 生命周期（本 matcher 内的数据流）
 * --------------------------------------------------------------------------
 *   setup() 装配
 *     └─ ADAPTER 用 workURLs 正则命中当前 URL → 选定本 matcher
 *          └─ fetchPagesSource()  —— 异步生成器，逐页产出 Document（懒加载）
 *               └─ parseImgNodes(page) —— 把每页 Document 解析成 ImageNode[]
 *                    └─ fetchOriginMeta(node) —— 给出最终下载用的原图 URL
 *                         └─ 下载 / 大图浏览 / 网格展示
 * ============================================================================
 */
import ImageNode from "../../img-node";
import { BaseMatcher, OriginMeta, Result } from "../platform";
import { ADAPTER } from "../adapt";
import { GalleryMeta } from "../../download/gallery-meta";

class PicyyMatcher extends BaseMatcher<Document> {
  /** 从任意页面 URL 中提取画廊路径要素：/html/年/月/画廊ID.html */
  static readonly GALLERY_RE = /177picyy\.com\/html\/(\d{4})\/(\d{2})\/(\d+)\.html/;

  /**
   * 从单页 Document 中挑出漫画图，构造 ImageNode[]。
   * ---------------------------------------------------------------
   * 过滤规则：
   *  1. 只取 `.entry-content` 内的 img（避开页眉/页脚/侧栏装饰图）。
   *  2. 真实地址优先取 data-lazy-src，其次 src；两者都不含 uploads 路径则跳过
   *     （这能顺带过滤掉 WordPress 的 timthumb 缩略图、头像等非漫画图）。
   *  3. 按 URL 去重：漫画站同一张图常在页面里重复出现（如 lazy + 已加载双份）。
   *
   * ImageNode 构造参数顺序（易错，务必牢记）：
   *   new ImageNode(thumbnailSrc, href, title, delaySRC?, originSrc?, wh?)
   *     ① thumbnailSrc —— 网格缩略图地址（用原图地址即可，浏览器会按容器缩放）
   *     ② href         —— 点击后跳转的大图页链接（本站无独立大图页，用原图地址占位）
   *     ③ title        —— 图片标题 / 文件名（用 alt，缺失时回退为 page_N）。
   *                        【务必带扩展名】：下载产物的后缀只取自 title，框架不从
   *                        URL / blob 推断扩展名，无后缀会导致下载文件没有 .jpg。
   *                        见 pickImages 内的扩展名强制拼接逻辑。
   *     ④ delaySRC     —— 可选，延迟加载的占位图；本站不需要，传 undefined
   *     ⑤ originSrc    —— 可选，原图下载地址；本站原图即漫画图，直接填 url
   *                       （填上后 fetchOriginMeta 即可直接复用，免二次请求）
   */
  private static pickImages(doc: Document): ImageNode[] {
    const entry = doc.querySelector(".entry-content");
    if (!entry) return [];
    const seen = new Set<string>();
    const nodes: ImageNode[] = [];
    let idx = 0;
    for (const im of Array.from(entry.querySelectorAll("img"))) {
      let url =
        im.getAttribute("data-lazy-src") || im.getAttribute("src") || "";
      // 升级为 https：当前画廊页是 https，若保留 http 会被浏览器以
      // 混合内容（mixed content）策略阻止加载，导致缩略图/原图全空白。
      url = url.replace(/^http:\/\//, "https://");
      if (!/img\.177picyy\.com\/uploads\//.test(url)) continue;
      if (seen.has(url)) continue;
      seen.add(url);
      idx++;
      // ── 文件名（title）必须带扩展名（关键下载修复）──────────────────────
      // comic-looms 的下载产物后缀【完全取自 ImageNode.title】：downloader.ts
      // 只在 numbers 模式用 title.split(".").pop() 取扩展名，其它模式直接以
      // title 作为文件名，框架既不会从 URL 也不会从 blob 的 content-type 推断
      // 扩展名。若 title 没有 .xxx，下载文件就没有后缀（如 numbers 模式得到
      // "001.page_1"、其它模式得到 "page_1"）—— 这正是本次「下载文件无 .jpg」
      // 的根因。因此这里从真实图片 URL 取出扩展名（如 jpg）强制拼到 title 末尾，
      // 与 nhentai / wnacg / ehentai 等成熟 matcher 的处理方式一致。
      const alt = im.getAttribute("alt")?.trim();
      const rawName = alt && alt.length > 0 ? alt : `page_${idx}`;
      const ext = url.split("?")[0].match(/\.(\w+)$/)?.[1] || "jpg";
      const title = /(\.\w+)$/.test(rawName) ? rawName : `${rawName}.${ext}`;
      // 缩略图、跳转链接、原图三项都用同一个漫画图地址
      nodes.push(new ImageNode(url, url, title, undefined, url));
    }
    return nodes;
  }

  /**
   * 从分页控件推导最大页数。
   * ---------------------------------------------------------------
   * 注意陷阱：第 1 页链接以「画廊 ID + .html」结尾（无 /N/），
   * 若用粗糙的正则 `/(\d+)\/?$/` 会把画廊 ID 误当成页数。
   * 因此这里严格匹配 `/html/年/月/ID.html/N/` 形态，忽略第 1 页链接，
   * 只从形如 /N/ 的链接中取最大值。
   */
  private static maxPage(doc: Document): number {
    let max = 1;
    for (const a of Array.from(doc.querySelectorAll(".page-links a"))) {
      const h = a.getAttribute("href") || "";
      const m = h.match(/html\/\d{4}\/\d{2}\/\d+\.html\/(\d+)\/?$/);
      if (m) max = Math.max(max, parseInt(m[1], 10));
    }
    return max;
  }

  /**
   * 抽象方法 1/3：fetchPagesSource
   * ---------------------------------------------------------------
   * 异步生成器（AsyncGenerator），负责「逐页产出页面源」。
   * 重要特性：懒加载 —— UI 滚动到底需要下一页时才会调用一次 .next()，
   * 因此这里不要一次性把所有页都 fetch 完，而是边 yield 边按需推进。
   *
   * 实现思路：
   *  1. 用 GALLERY_RE 从当前 URL 取出 年/月/ID，拼出 base（第 1 页地址）。
   *  2. 先 fetch 首页，解析出 maxPage（总页数）。
   *  3. 首页 yield 出去；随后从 n=2 到 max，逐页 fetch 并 yield。
   *  4. 单页失败只跳过该页（warn），不中断整本；首页失败则整体 err。
   *
   * yield 约定：成功用 Result.ok(doc)，失败用 Result.err(error)。
   */
  /**
   * 带退避重试的页面抓取。
   * ---------------------------------------------------------------
   * 站点（177picyy）对短时间内的高频/累计请求会直接 RST（浏览器侧表现为
   * TypeError: Failed to fetch）。单次手动请求可成功，说明是限流而非网络故障，
   * 因此这里采用「每页之间让步 + 单页失败递增退避重试」来稳定抓取。
   */
  private async fet(url: string, tries = 4): Promise<string> {
    let lastErr: unknown;
    for (let i = 0; i < tries; i++) {
      try {
        const r = await fetch(url, { credentials: "include" });
        if (!r.ok) throw new Error("HTTP " + r.status);
        return await r.text();
      } catch (e) {
        lastErr = e;
        await new Promise((res) => setTimeout(res, 1500 * (i + 1))); // 递增退避：1.5s / 3s / 4.5s
      }
    }
    throw lastErr;
  }

  async *fetchPagesSource(): AsyncGenerator<Result<Document>> {
    const m = location.href.match(PicyyMatcher.GALLERY_RE);
    if (!m) return;
    const base = `https://www.177picyy.com/html/${m[1]}/${m[2]}/${m[3]}.html`;

    // 首页（无 /N/）—— 同时用来推导总页数
    try {
      const firstTxt = await this.fet(base);
      const firstDoc = new DOMParser().parseFromString(firstTxt, "text/html");
      const max = PicyyMatcher.maxPage(firstDoc);
      yield Result.ok(firstDoc);
      for (let n = 2; n <= max; n++) {
        // 限流避让：每页之间主动让步 1.5s，降低被站点 RST 的概率
        await new Promise((res) => setTimeout(res, 1500));
        try {
          const txt = await this.fet(`${base}/${n}/`);
          const doc = new DOMParser().parseFromString(txt, "text/html");
          yield Result.ok(doc);
        } catch (e) {
          console.warn(`[177picyy] 跳过第 ${n} 页失败:`, e);
        }
      }
    } catch (e) {
      console.error("[177picyy] 首页抓取失败:", e);
      yield Result.err(e as Error);
    }
  }

  /**
   * 抽象方法 2/3：parseImgNodes
   * ---------------------------------------------------------------
   * 把「一页页面源」转成 ImageNode[]。这里直接复用上面写好的 pickImages。
   * 注意：如果某站在这一步就能拿到原图地址，就填进 ImageNode 的第 5 个
   * 参数 originSrc，这样下一步 fetchOriginMeta 可直接返回，省一次请求。
   */
  async parseImgNodes(page: Document): Promise<ImageNode[]> {
    return PicyyMatcher.pickImages(page);
  }

  /**
   * 抽象方法 3/3：fetchOriginMeta
   * ---------------------------------------------------------------
   * 返回每张图最终用于「大图浏览 + 下载」的原图地址。
   * 输入：ImageNode（已在 parseImgNodes 阶段填好 originSrc）。
   * 输出：OriginMeta = { url, title?, href? }，至少要有 url。
   * 因为本站原图与缩略图同地址，这里直接复用 node.originSrc（兜底用 thumbnailSrc）。
   * 若某站需要换 CDN 重试，可利用第二个参数 retry 做分支处理。
   */
  async fetchOriginMeta(node: ImageNode): Promise<OriginMeta> {
    return { url: node.originSrc || node.thumbnailSrc };
  }

  /**
   * 可选覆写：galleryMeta
   * ---------------------------------------------------------------
   * 决定「打包下载的 ZIP 文件名 + 标签」所用的标题。
   * 默认实现会用 document.title，但本站 title 带站点后缀，不够干净，
   * 因此改取正文标题 h1.entry-title（例如「[黒越陽] らぶぱい...」）。
   */
  galleryMeta(): GalleryMeta {
    const h1 =
      document.querySelector("h1.entry-title")?.textContent?.trim() ||
      document.title;
    return new GalleryMeta(location.href, h1);
  }
}

/**
 * 注册本 matcher（无需改 main.ts，模块加载即执行）。
 * ---------------------------------------------------------------
 *  - name     ：全局唯一标识，同时作为「每站单独配置」的 key，重名会导致配置串台。
 *  - workURLs ：真正起匹配开关作用的正则数组，regex.test(location.href) 命中即激活。
 *               （注意：文档骨架里的 name()/workURL() 方法并不存在，名字写在这里。）
 *  - match    ：仅作为站点作用域的元数据/文档提示，运行时并不参与匹配，可省略。
 *  - constructor ：返回 matcher 实例的工厂函数。
 */
ADAPTER.addSetup({
  name: "177picyy",
  workURLs: [/177picyy\.com\/html\/\d{4}\/\d{2}\/\d+\.html(\/\d+)?\/?$/],
  match: ["https://www.177picyy.com/*"],
  constructor: () => new PicyyMatcher(),
});
