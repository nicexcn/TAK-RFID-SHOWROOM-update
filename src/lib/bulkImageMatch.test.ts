import { describe, expect, it } from "vitest";
import { matchBulkImages } from "./bulkImageMatch";

const codeProduct = { id: "code", productCode: " DXP 1380XM ", rfidTag: null };
const tagProduct = { id: "tag", productCode: null, rfidTag: " E280 ABC " };
const products = [codeProduct, tagProduct];

function files(...names: string[]) {
  return names.map((name) => ({ name }));
}

describe("matchBulkImages", () => {
  it("matches exact codes and RFID tags with case and whitespace normalized", () => {
    const selected = files(" dxp\t1380xm .JPG", "e280 aBc.png");
    expect(matchBulkImages(selected, products)).toEqual({
      matched: [
        { file: selected[0], product: codeProduct, n: 0 },
        { file: selected[1], product: tagProduct, n: 0 },
      ],
      unmatched: [],
    });
  });

  it("matches numeric dash and underscore suffixes for both codes and tags", () => {
    const selected = files("DXP1380XM-2.jpg", "DXP1380XM_03.png", "E280ABC_4.webp", "E280ABC-0.jpg");
    expect(matchBulkImages(selected, products).matched).toEqual([
      { file: selected[0], product: codeProduct, n: 2 },
      { file: selected[1], product: codeProduct, n: 3 },
      { file: selected[2], product: tagProduct, n: 4 },
      { file: selected[3], product: tagProduct, n: 0 },
    ]);
  });

  it("prefers exact matches over suffixes and product codes over RFID tags", () => {
    const base = { productCode: "PC", rfidTag: "PC-2" };
    const exact = { productCode: "PC-2", rfidTag: null };
    const selected = files("PC-2.jpg");
    expect(matchBulkImages(selected, [base, exact]).matched).toEqual([
      { file: selected[0], product: exact, n: 0 },
    ]);
  });

  it("ignores null, missing, empty, and whitespace-only identifiers", () => {
    const selected = files(".jpg", "unknown.jpg", "DXP1380XM.jpg", "E280ABC.jpg");
    const result = matchBulkImages(selected, [
      { productCode: null, rfidTag: null },
      {},
      { productCode: "", rfidTag: " \t " },
      ...products,
    ]);
    expect(result.matched.map((m) => m.product)).toEqual(products);
    expect(result.unmatched).toEqual([".jpg", "unknown.jpg"]);
  });

  it("uses the leaf filename and strips only the last extension", () => {
    const dotted = { productCode: "PC.001", rfidTag: null };
    const selected = files("folder/PC.001.jpg", "folder\\PC.001_2.png");
    expect(matchBulkImages(selected, [dotted]).matched).toEqual([
      { file: selected[0], product: dotted, n: 0 },
      { file: selected[1], product: dotted, n: 2 },
    ]);
  });

  it("does not guess brand prefixes, partial codes, or nonnumeric suffixes", () => {
    const selected = files("TAK-DXP1380XM.jpg", "1380XM.jpg", "DXP1380XM-cover.jpg", "DXP1380XM-2-extra.jpg", "DXP1380XM2.jpg");
    expect(matchBulkImages(selected, products)).toEqual({
      matched: [],
      unmatched: selected.map((f) => f.name),
    });
  });

  it("recomputes previously selected files when the catalog arrives", () => {
    const selected = files("DXP1380XM.jpg", "unknown.jpg");
    expect(matchBulkImages(selected, []).unmatched).toEqual(selected.map((f) => f.name));
    expect(matchBulkImages(selected, products)).toEqual({
      matched: [{ file: selected[0], product: codeProduct, n: 0 }],
      unmatched: ["unknown.jpg"],
    });
    expect(matchBulkImages([], products)).toEqual({ matched: [], unmatched: [] });
  });
});
