import type { SyntheticEvent } from "react";

export const imageFallback = "/uploads/general/image-unavailable.svg";

const imageAssets: Record<string, string> = {
  "photo-1495474472287-4d71bcdd2085": "/uploads/hero/coffee-ritual.webp",
  "photo-1511920170033-f8396924c348": "/uploads/gallery/coffee-bar.webp",
  "photo-1442512595331-e89e73853f31": "/uploads/coffee/flat-white.webp",
  "photo-1493857671505-72967e2e2760": "/uploads/gallery/cafe-interior.webp",
  "photo-1509042239860-f550ce710b93": "/uploads/coffee/served-coffee.webp",
  "photo-1553909489-cd47e0ef937f": imageFallback,
  "photo-1498804103079-a6351b050096": "/uploads/gallery/cafe-welcome.webp",
  "photo-1497366754035-f200968a6e72": "/uploads/gallery/cafe-space.webp",
  "photo-1510707577719-ae7c14805e3a": "/uploads/coffee/espresso.webp",
  "photo-1514432324607-a09d9b4aefdd": "/uploads/coffee/americano.webp",
  "photo-1572442388796-11668a67e53d": "/uploads/coffee/cappuccino.webp",
  "photo-1461023058943-07fcbe16d735": "/uploads/coffee/latte.webp",
  "photo-1578314675249-a6910f80cc4e": "/uploads/coffee/mocha.webp",
  "photo-1517701604599-bb29b565090c": "/uploads/coffee/iced-coffee.webp",
  "photo-1521390188846-e2a3a97453a0": "/uploads/food/chicken-sandwich.webp",
  "photo-1568901346375-23c9450c58cd": "/uploads/food/shahi-burger.webp",
  "photo-1573080496219-bb080dd4f877": "/uploads/food/golden-fries.webp",
  "photo-1562967914-608f82629710": "/uploads/food/chicken-nuggets.webp",
  "photo-1473093295043-cdd812d0e601": "/uploads/food/alfredo-pasta.webp",
  "photo-1574071318508-1cdbab80d002": "/uploads/food/margherita-pizza.webp",
  "photo-1626700051175-6818013e1d4f": "/uploads/food/chicken-wrap.webp",
  "photo-1606313564200-e75d5e30476c": "/uploads/desserts/chocolate-brownie.webp",
  "photo-1578985545062-69928b1d9587": "/uploads/desserts/chocolate-cake.webp",
  "photo-1533134242443-d4fd215305ad": "/uploads/desserts/cheesecake.webp",
  "photo-1499636136210-6f4ee915583e": "/uploads/desserts/butter-cookies.webp",
  "photo-1551024506-0bccd828d307": "/uploads/desserts/sugar-donuts.webp",
};

export function imageUrl(image: string | null | undefined): string {
  if (!image) return imageFallback;
  if (image.startsWith("http://") || image.startsWith("https://") || image.startsWith("/")) return image;
  return imageAssets[image] ?? imageFallback;
}

export function handleImageError(event: SyntheticEvent<HTMLImageElement>): void {
  const image = event.currentTarget;
  if (image.getAttribute("src") !== imageFallback) image.src = imageFallback;
}
