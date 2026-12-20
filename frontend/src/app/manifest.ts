import type { MetadataRoute } from "next";

/**
 * Lets the browser install Mike as an app (Add to Home Screen on iOS,
 * Install on desktop Chrome). Installed, it opens in its own window without
 * the browser chrome and keeps its page when the person switches to another
 * app and back, instead of behaving like one more browser tab.
 */
export default function manifest(): MetadataRoute.Manifest {
    return {
        name: "Mike",
        short_name: "Mike",
        description:
            "AI-powered legal document analysis and contract review platform.",
        id: "/",
        start_url: "/",
        scope: "/",
        display: "standalone",
        background_color: "#f5f5f5",
        theme_color: "#f5f5f5",
        icons: [
            { src: "/icon-192.png", sizes: "192x192", type: "image/png" },
            { src: "/icon-512.png", sizes: "512x512", type: "image/png" },
            {
                src: "/icon-maskable-512.png",
                sizes: "512x512",
                type: "image/png",
                purpose: "maskable",
            },
        ],
    };
}
