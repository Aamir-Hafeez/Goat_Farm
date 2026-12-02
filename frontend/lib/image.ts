// Resize an image file in the browser and return it as a compact JPEG data URL.
export function fileToResizedDataUrl(file: File, maxSize = 600): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('Could not read the image'));
    reader.onload = () => {
      const img = new Image();
      img.onerror = () => reject(new Error('Invalid image file'));
      img.onload = () => {
        const scale = Math.min(1, maxSize / Math.max(img.width, img.height));
        const canvas = document.createElement('canvas');
        canvas.width = Math.round(img.width * scale);
        canvas.height = Math.round(img.height * scale);
        canvas.getContext('2d')!.drawImage(img, 0, 0, canvas.width, canvas.height);
        resolve(canvas.toDataURL('image/jpeg', 0.8));
      };
      img.src = reader.result as string;
    };
    reader.readAsDataURL(file);
  });
}

// Resize an image, upload it through the API (stored in R2 when configured)
// and return the URL to save in photo_url.
export async function fileToUploadedPhotoUrl(file: File): Promise<string> {
  const { fetchApi } = await import('./api');
  const dataUrl = await fileToResizedDataUrl(file);
  const res = await fetchApi('/uploads', { method: 'POST', body: JSON.stringify({ data_url: dataUrl }) });
  return res.data.url;
}
