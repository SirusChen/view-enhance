import { GalleryMeta } from "../download/gallery-meta";
import ImageNode from "../img-node";
import { BaseMatcher, OriginMeta, Result } from "./platform";

export class Pic177Matcher extends BaseMatcher<Document> {
  meta?: GalleryMeta;

  name(): string {
    return "177pic";
  }

  workURL(): RegExp {
    return /github\.com/;
  }

  async *fetchPagesSource(): AsyncGenerator<Result<Document>> {
    yield Result.ok(document);
    // 分页逻辑示例（根据实际网站结构实现）
    // let nextPage = this.findNextPage(document);
    // while(nextPage) {
    //   const doc = await fetchPage(nextPage);
    //   yield Result.ok(doc);
    //   nextPage = this.findNextPage(doc);
    // }
  }

  async parseImgNodes(doc: Document): Promise<ImageNode[]> {
    const nodes: ImageNode[] = [];
    // 示例解析逻辑，根据实际DOM结构调整
    doc.querySelectorAll(".gallery-item").forEach((item, i) => {
      const img = item.querySelector("img");
      if (!img) return;
      const href = item.getAttribute("href") || window.location.href;
      nodes.push(new ImageNode(img.src, href, `${i+1}.jpg`));
    });
    return nodes;
  }

  async fetchOriginMeta(node: ImageNode): Promise<OriginMeta> {
    // 示例原图获取逻辑
    const doc = await window.fetch(node.href)
      .then(res => res.text())
      .then(text => new DOMParser().parseFromString(text, "text/html"));

    const originImg = doc.querySelector("#origin-image") as HTMLImageElement;
    if (!originImg) throw new Error("Origin image not found");

    return {
      url: originImg.src,
      title: originImg.src.split("/").pop() || "unknown.jpg"
    };
  }
}