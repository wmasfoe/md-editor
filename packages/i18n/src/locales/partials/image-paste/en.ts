import type { TranslationSchema } from "../../zh";

export const imagePasteEn: TranslationSchema["imagePaste"] = {
  documentChanged:
    "The document changed or the editor is unavailable. Try inserting the image again.",
  selectSingleCell: "Place the cursor in a single table cell, then paste the image again.",
  savedWithoutInsert: "Could not insert the image. The file was saved as {{src}}",
};
