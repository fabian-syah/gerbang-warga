import QRCode from "qrcode";

export async function generateQrDataUrl(qrToken: string): Promise<string> {
  return QRCode.toDataURL(qrToken, {
    width: 360,
    margin: 2,
    color: { dark: "#0F172A", light: "#FFFFFF" },
  });
}

export async function downloadQrPng(qrToken: string, fileLabel?: string): Promise<void> {
  const dataUrl = await generateQrDataUrl(qrToken);
  const safeName = (fileLabel || qrToken)
    .toLowerCase()
    .replace(/[^a-z0-9-_]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40);
  const link = document.createElement("a");
  link.href = dataUrl;
  link.download = `tiket-qr-${safeName || "warga"}.png`;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
}
