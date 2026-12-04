import type { MenuItem, SiteSettings } from "./types";
import { imageUrl } from "./image-assets";

type PageMetadata = { title: string; description: string; image: string };

const pages: Record<string, PageMetadata> = {
  "/": {
    title: "SHAHI CAFE | Coffee, Food & Cafe Ordering",
    description: "Explore SHAHI CAFE for thoughtfully brewed coffee, freshly made food, and easy cafe ordering.",
    image: "/uploads/hero/coffee-ritual.webp",
  },
  "/menu": {
    title: "Cafe Menu & Online Ordering | SHAHI CAFE",
    description: "Browse coffee, food, snacks, and desserts on the SHAHI CAFE menu. Choose your favorites and order with ease.",
    image: "/uploads/hero/coffee-ritual.webp",
  },
  "/story": {
    title: "Our Story | SHAHI CAFE",
    description: "Discover the values, coffee, food, and hospitality behind the SHAHI CAFE experience.",
    image: "/uploads/gallery/cafe-interior.webp",
  },
  "/reviews": {
    title: "Food & Coffee Reviews | SHAHI CAFE",
    description: "Explore customer reviews and clearly labeled examples for SHAHI CAFE coffee, food, and desserts.",
    image: "/uploads/gallery/cafe-welcome.webp",
  },
  "/visit": {
    title: "Visit SHAHI CAFE | Location & Opening Hours",
    description: "Find SHAHI CAFE contact details, configured location, directions, and opening hours.",
    image: "/uploads/gallery/cafe-space.webp",
  },
  "/admin": {
    title: "Admin Sign In | SHAHI CAFE",
    description: "Private SHAHI CAFE administration.",
    image: "/uploads/hero/coffee-ritual.webp",
  },
  "/owner-admin": {
    title: "Owner Admin | SHAHI CAFE",
    description: "Private owner controls for SHAHI CAFE.",
    image: "/uploads/hero/coffee-ritual.webp",
  },
};

const weekDays: Record<string, string> = {
  Saturday: "https://schema.org/Saturday",
  Sunday: "https://schema.org/Sunday",
  Monday: "https://schema.org/Monday",
  Tuesday: "https://schema.org/Tuesday",
  Wednesday: "https://schema.org/Wednesday",
  Thursday: "https://schema.org/Thursday",
  Friday: "https://schema.org/Friday",
};

function publicOrigin(configuredOrigin: string): string | null {
  const candidate = configuredOrigin.trim() || window.location.origin;
  try {
    const url = new URL(candidate);
    if (url.protocol !== "https:" || url.hostname === "localhost" || url.hostname === "::1" || url.hostname === "[::1]" || url.hostname.startsWith("127.")) return null;
    return url.origin;
  } catch {
    return null;
  }
}

function updateMeta(attribute: "name" | "property", key: string, value: string): void {
  let tag = document.head.querySelector<HTMLMetaElement>(`meta[${attribute}="${key}"]`);
  if (!tag) {
    tag = document.createElement("meta");
    tag.setAttribute(attribute, key);
    document.head.append(tag);
  }
  tag.content = value;
}

function validBusinessAddress(settings: SiteSettings | null): string {
  const address = settings?.address.trim() || "";
  return address && !address.toLowerCase().includes("not set") ? address : "";
}

function buildStructuredData(pathname: string, origin: string, items: MenuItem[], settings: SiteSettings | null): object {
  const address = validBusinessAddress(settings);
  const hours = Object.entries(settings?.hours || {}).flatMap(([day, schedule]) => {
    const dayOfWeek = weekDays[day];
    if (!dayOfWeek || !schedule.open || !schedule.close) return [];
    if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(schedule.open) || !/^([01]\d|2[0-3]):[0-5]\d$/.test(schedule.close)) return [];
    return [{ "@type": "OpeningHoursSpecification", dayOfWeek, opens: schedule.open, closes: schedule.close }];
  });
  const socialLinks = Object.values(settings?.social || {}).filter((value) => {
    try { return Boolean(value) && new URL(value).protocol === "https:"; } catch { return false; }
  });
  const graph: object[] = [
    {
      "@type": "Organization",
      "@id": `${origin}/#organization`,
      name: "SHAHI CAFE",
      url: `${origin}/`,
      logo: `${origin}/logo.png`,
      sameAs: socialLinks.length ? socialLinks : undefined,
    },
    {
      "@type": "CafeOrCoffeeShop",
      "@id": `${origin}/#cafe`,
      name: "SHAHI CAFE",
      description: "A royal taste. A modern experience.",
      url: `${origin}/`,
      image: `${origin}/uploads/hero/coffee-ritual.webp`,
      logo: `${origin}/logo.png`,
      hasMenu: `${origin}/menu#menu`,
      telephone: settings?.phone.trim() || undefined,
      email: settings?.email.trim() || undefined,
      address: address ? { "@type": "PostalAddress", streetAddress: address } : undefined,
      hasMap: settings?.mapEmbedUrl || undefined,
      openingHoursSpecification: hours.length ? hours : undefined,
      sameAs: socialLinks.length ? socialLinks : undefined,
      parentOrganization: { "@id": `${origin}/#organization` },
    },
    {
      "@type": "WebSite",
      "@id": `${origin}/#website`,
      name: "SHAHI CAFE",
      url: `${origin}/`,
      publisher: { "@id": `${origin}/#organization` },
    },
  ];

  if (pathname === "/" || pathname === "/menu") {
    const categories = [...new Set(items.map((item) => item.category))];
    graph.push({
      "@type": "Menu",
      "@id": `${origin}/menu#menu`,
      name: "SHAHI CAFE Menu",
      hasMenuSection: categories.map((category) => ({
        "@type": "MenuSection",
        name: category,
        hasMenuItem: items.filter((item) => item.category === category).map((item) => ({
          "@type": "MenuItem",
          name: item.name,
          description: item.description || undefined,
          image: new URL(imageUrl(item.image), origin).href,
          offers: {
            "@type": "Offer",
            price: item.price,
            priceCurrency: "BDT",
            availability: "https://schema.org/InStock",
          },
        })),
      })),
    });
  }

  const breadcrumbLabels: Record<string, string> = {
    "/story": "Our Story",
    "/reviews": "Reviews",
    "/visit": "Visit Us",
  };
  if (breadcrumbLabels[pathname]) {
    graph.push({
      "@type": "BreadcrumbList",
      itemListElement: [
        { "@type": "ListItem", position: 1, name: "Home", item: `${origin}/` },
        { "@type": "ListItem", position: 2, name: breadcrumbLabels[pathname], item: `${origin}${pathname}` },
      ],
    });
  }

  return { "@context": "https://schema.org", "@graph": graph };
}

export function updateSeoMetadata(pathname: string, items: MenuItem[], settings: SiteSettings | null, configuredOrigin: string): void {
  const metadata = pages[pathname];
  const origin = publicOrigin(configuredOrigin);
  const isPublicRoute = Boolean(metadata && pathname !== "/admin" && pathname !== "/owner-admin");
  const indexable = Boolean(origin && isPublicRoute);
  const canonicalPath = pathname === "/menu" ? "/" : pathname;

  document.title = metadata?.title || "Page Not Found | SHAHI CAFE";
  updateMeta("name", "description", metadata?.description || "This SHAHI CAFE page could not be found.");
  updateMeta("name", "robots", indexable ? "index,follow" : "noindex,nofollow");
  updateMeta("name", "googlebot", indexable ? "index,follow" : "noindex,nofollow");
  updateMeta("property", "og:type", "website");
  updateMeta("property", "og:site_name", "SHAHI CAFE");
  updateMeta("property", "og:title", metadata?.title || "Page Not Found | SHAHI CAFE");
  updateMeta("property", "og:description", metadata?.description || "This SHAHI CAFE page could not be found.");
  updateMeta("property", "og:image:alt", "SHAHI CAFE coffee and cafe experience");
  updateMeta("name", "twitter:card", "summary_large_image");
  updateMeta("name", "twitter:title", metadata?.title || "Page Not Found | SHAHI CAFE");
  updateMeta("name", "twitter:description", metadata?.description || "This SHAHI CAFE page could not be found.");

  let canonical = document.head.querySelector<HTMLLinkElement>('link[rel="canonical"]');
  if (origin && metadata && pathname !== "/admin") {
    if (!canonical) {
      canonical = document.createElement("link");
      canonical.rel = "canonical";
      document.head.append(canonical);
    }
    canonical.href = `${origin}${canonicalPath}`;
  } else {
    canonical?.remove();
  }

  if (origin && metadata) {
    const imageUrl = `${origin}${metadata.image}`;
    updateMeta("property", "og:url", `${origin}${canonicalPath}`);
    updateMeta("property", "og:image", imageUrl);
    updateMeta("name", "twitter:image", imageUrl);
  } else {
    document.head.querySelector('meta[property="og:url"]')?.remove();
    document.head.querySelector('meta[property="og:image"]')?.remove();
    document.head.querySelector('meta[name="twitter:image"]')?.remove();
  }

  const structuredData = origin && metadata && pathname !== "/admin"
    ? buildStructuredData(pathname, origin, items, settings)
    : null;
  let schemaScript = document.head.querySelector<HTMLScriptElement>("#shahi-structured-data");
  if (!structuredData) {
    schemaScript?.remove();
  } else {
    if (!schemaScript) {
      schemaScript = document.createElement("script");
      schemaScript.id = "shahi-structured-data";
      schemaScript.type = "application/ld+json";
      const nonce = document.head.querySelector<HTMLMetaElement>('meta[name="csp-nonce"]')?.content;
      if (nonce) schemaScript.nonce = nonce;
      document.head.append(schemaScript);
    }
    schemaScript.textContent = JSON.stringify(structuredData);
  }
}
