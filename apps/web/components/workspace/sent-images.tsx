/** The photos on a message the analyst just sent. Names of files stay a separate list. */
export function SentImages({ images }: { images: { url: string; alt: string }[] }) {
  if (images.length === 0) return null;
  return (
    <ul
      data-testid="moe-user-message-images"
      aria-label="Images sent with this message"
      className="mt-1.5 flex flex-wrap gap-1"
    >
      {images.map((img, k) => (
        <li key={`${img.url}-${k}`}>
          <img src={img.url} alt={img.alt} className="h-16 max-w-[160px] rounded-sm object-cover" />
        </li>
      ))}
    </ul>
  );
}
