import { siteUrl } from "@/lib/site-url";
import { Metadata } from "next";

import RegisterClient from "./page-client";

const data = {
  description: "Signup to DocuSend PaperMaker",
  title: "Sign up | DocuSend PaperMaker",
  url: "/register",
};

export const metadata: Metadata = {
  metadataBase: new URL(siteUrl),
  title: data.title,
  description: data.description,
  openGraph: {
    title: data.title,
    description: data.description,
    url: data.url,
    siteName: "DocuSend PaperMaker",
    images: [
      {
        url: "/api/og?title=Secure%20document%20sharing",
        width: 800,
        height: 600,
      },
    ],
    locale: "en_US",
    type: "website",
  },
  twitter: {
    card: "summary_large_image",
    title: data.title,
    description: data.description,
    images: ["/api/og?title=Secure%20document%20sharing"],
  },
};

export default function RegisterPage() {
  return <RegisterClient />;
}
