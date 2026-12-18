import * as pdfjsLib from "pdfjs-dist/legacy/build/pdf.mjs";
import pdfWorkerUrl from "pdfjs-dist/legacy/build/pdf.worker.min.mjs?url";

pdfjsLib.GlobalWorkerOptions.workerSrc = pdfWorkerUrl;

export interface ExtractedDocument {
  title: string;
  content: string;
}

export const MAX_DOCUMENTS = 10;
export const MAX_DOCUMENT_CHARS = 20_000;

export async function extractDocumentFromFile(file: File): Promise<ExtractedDocument> {
  const extension = file.name.split(".").pop()?.toLowerCase();
  let content: string;

  if (extension === "pdf") {
    const data = await file.arrayBuffer();
    const pdf = await pdfjsLib.getDocument({ data }).promise;
    const pages: string[] = [];
    for (let pageNumber = 1; pageNumber <= pdf.numPages; pageNumber += 1) {
      const page = await pdf.getPage(pageNumber);
      const textContent = await page.getTextContent();
      const pageText = textContent.items
        .map((item) => ("str" in item && typeof item.str === "string" ? item.str : ""))
        .join(" ")
        .trim();
      if (pageText) {
        pages.push(pageText);
      }
    }
    content = pages.join("\n\n").trim();
  } else if (extension === "txt" || extension === "md") {
    content = (await file.text()).trim();
  } else {
    throw new Error("Unsupported file type. Upload a PDF, TXT, or MD file.");
  }

  if (!content) {
    throw new Error("No readable text could be extracted from this file.");
  }

  const title = file.name.replace(/\.[^.]+$/, "").trim() || "Untitled document";
  return { title, content };
}
