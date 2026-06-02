"use client";

import { Page, EmptyState, BlockStack, Card, Text, Button, ButtonGroup } from "@shopify/polaris";
import { useState } from "react";
import { useAppBridge } from "@shopify/app-bridge-react";

const DASHBOARD_URL =
  process.env.NEXT_PUBLIC_SITE_URL ?? "https://chekkify.com";
const API = process.env.NEXT_PUBLIC_API_URL ?? "http://localhost:3001";

/**
 * First-install landing for the embedded app (Q5b: EmptyState + CTA).
 * Plan seçimi Shopify hosted plan sayfasına gider (App Pricing) — harici ödeme YOK.
 */
export default function EmbeddedOnboardingPage() {
  const shopify = useAppBridge();
  const [selecting, setSelecting] = useState(false);

  // Shopify hosted plan seçim sayfasına yönlendir (embedded iframe'den admin'e: _top).
  async function handleSelectPlan() {
    setSelecting(true);
    try {
      const token = await shopify.idToken();
      const res = await fetch(`${API}/shopify-session/billing/select`, {
        method: "POST",
        headers: { Authorization: `Bearer ${token}` },
      });
      const json = (await res.json()) as { url?: string };
      if (res.ok && json.url) {
        open(json.url, "_top");
        return;
      }
    } catch {
      /* yut — tekrar denenebilir */
    } finally {
      setSelecting(false);
    }
  }

  return (
    <Page
      title="Hoş geldin"
      subtitle="Chekkify mağazana bağlandı. İlk siparişin gelince Genel bakış ekranı dolar."
    >
      <BlockStack gap="500">
        <Card>
          <EmptyState
            heading="İlk siparişin gelince burada görünecek"
            action={{
              content: "Plan seç",
              onAction: handleSelectPlan,
              loading: selecting,
            }}
            secondaryAction={{
              content: "Mağaza ayarları",
              url: `${DASHBOARD_URL}/shops`,
              target: "_blank",
              external: true,
            }}
            image="/window.svg"
          >
            <p>
              Webhook kuruldu, müşteri SMS&apos;leri otomatik gidiyor. Plan seçerek
              SMS kotanı belirle ve mağaza ayarlarından şablonunu özelleştir.
            </p>
          </EmptyState>
        </Card>

        <Card>
          <BlockStack gap="300">
            <Text as="h2" variant="headingMd" fontWeight="medium">
              Sıradaki adımlar
            </Text>
            <Text as="p" tone="subdued">
              Plan Shopify üzerinden seçilir; diğer ayarlar tam dashboard&apos;da yapılır.
            </Text>
            <ButtonGroup>
              <Button variant="primary" loading={selecting} onClick={handleSelectPlan}>
                Plan seç
              </Button>
              <Button url={`${DASHBOARD_URL}/shops`} target="_blank" external>
                SMS şablonunu özelleştir
              </Button>
              <Button
                url={`${DASHBOARD_URL}/blocking-rules`}
                target="_blank"
                external
              >
                Engelleme kurallarını ayarla
              </Button>
            </ButtonGroup>
          </BlockStack>
        </Card>
      </BlockStack>
    </Page>
  );
}
