import { beforeEach, afterEach, describe, expect, it, vi } from "vitest";
import type { ReactElement, ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import BulkImageImport from "./BulkImageImport";

const hooks = vi.hoisted(() => ({ states: [] as unknown[], index: 0 }));
const { uploadImage } = vi.hoisted(() => ({ uploadImage: vi.fn() }));

vi.mock("@/lib/uploadImage", () => ({ uploadImage }));
vi.mock("react", async (importOriginal) => ({
  ...await importOriginal<typeof import("react")>(),
  useState(initial: unknown) {
    const index = hooks.index++;
    if (!(index in hooks.states)) hooks.states[index] = initial;
    return [hooks.states[index], (value: unknown) => { hooks.states[index] = value; }];
  },
  useEffect: () => {},
  useMemo: (factory: () => unknown) => factory(),
  useRef: () => ({ current: null }),
}));

type Element = ReactElement<Record<string, unknown> & { children?: ReactNode }>;
function elements(node: ReactNode): Element[] {
  if (Array.isArray(node)) return node.flatMap(elements);
  if (!node || typeof node !== "object" || !("props" in node)) return [];
  const element = node as Element;
  return [element, ...elements(element.props.children)];
}

const onDone = vi.fn();
function render() {
  hooks.index = 0;
  return BulkImageImport({ onDone });
}
function select(files: File[]) {
  const input = elements(render()).find((element) => element.type === "input")!;
  (input.props.onChange as (event: unknown) => void)({ target: { files } });
}
function uploadButton() {
  return elements(render()).find((element) => element.type === "button" && typeof element.props.onClick === "function" && element.props.onClick.name === "handleUpload")!;
}

beforeEach(() => {
  hooks.states = [];
  hooks.index = 0;
  vi.clearAllMocks();
  vi.stubGlobal("Image", class {
    onload: (() => void) | null = null;
    naturalWidth = 100;
    naturalHeight = 100;
    set src(value: string) {
      if (value) queueMicrotask(() => this.onload?.());
    }
  });
  render();
  hooks.states[0] = [{ id: "p", name: "Product", productCode: "PC", rfidTag: null }];
  hooks.states[1] = false;
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: true, json: async () => ({ added: 1, products: 1, failed: 0, errors: [] }) }));
});
afterEach(() => vi.unstubAllGlobals());

const photo = () => new File(["photo"], "PC.jpg", { type: "image/jpeg" });

describe("BulkImageImport state and feedback", () => {
  it("clears the prior batch on invalid-only selection and shows rejection reasons", () => {
    select([photo()]);
    expect(uploadButton().props.disabled).toBe(false);
    select([new File(["text"], "notes.txt", { type: "text/plain" })]);
    expect(uploadButton().props.disabled).toBe(true);
    const html = renderToStaticMarkup(render());
    expect(html).toContain("No supported photo files found");
    expect(html).toContain("notes.txt: Unsupported photo type (text/plain)");
  });

  it("keeps the selection when the picker is cancelled", () => {
    select([photo()]);
    select([]);
    expect(uploadButton().props.disabled).toBe(false);
  });

  it("shows unknown-product images separately from rejected files", () => {
    select([photo(), new File(["photo"], "unknown.jpg", { type: "image/jpeg" }), new File(["text"], "notes.txt", { type: "text/plain" })]);
    const html = renderToStaticMarkup(render());
    expect(html).toContain("Show 1 unmatched file(s)");
    expect(html).toContain("unknown.jpg");
    expect(html).toContain("1 unsupported / unknown file(s)");
    expect(html).toContain("notes.txt:");
  });

  it("shows file errors without attaching or notifying on all-failed uploads", async () => {
    uploadImage.mockRejectedValue(new Error("Storage unavailable"));
    select([photo()]);
    await (uploadButton().props.onClick as () => Promise<void>)();
    expect(fetch).not.toHaveBeenCalled();
    expect(onDone).not.toHaveBeenCalled();
    const tree = render();
    const html = renderToStaticMarkup(tree);
    expect(html).toContain("No images imported");
    expect(html).toContain("PC.jpg: Storage unavailable");
    expect(elements(tree).some((element) => element.props.children === "Import more")).toBe(true);
  });

  it("notifies only after attachment succeeds and clears old results for invalid-only selection", async () => {
    uploadImage.mockResolvedValue("image-url");
    select([photo()]);
    await (uploadButton().props.onClick as () => Promise<void>)();
    expect(onDone).toHaveBeenCalledOnce();
    expect(renderToStaticMarkup(render())).toContain("Images imported!");
    const importMore = elements(render()).find((element) => element.props.children === "Import more")!;
    (importMore.props.onClick as () => void)();
    select([new File(["text"], "notes.txt", { type: "text/plain" })]);
    expect(renderToStaticMarkup(render())).not.toContain("Images imported!");
    expect(uploadButton().props.disabled).toBe(true);
  });
});
