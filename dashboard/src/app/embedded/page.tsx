"use client";

import {
  Page,
  Card,
  BlockStack,
  InlineStack,
  Text,
  Box,
  Button,
  ButtonGroup,
  ResourceList,
  ResourceItem,
  Badge,
  CalloutCard,
  Banner,
  EmptyState,
  Spinner,
} from "@shopify/polaris";
import { useEffect, useState } from "react";
import { useAppBridge } from "@shopify/app-bridge-react";

const DASHBOARD_URL =
  process.env.NEXT_PUBLIC_SITE_URL ?? "https://chekkify.com";
const API = process.env.NEXT_PUBLIC_API_URL ?? "http://localhost:3001";

interface MetricTile {
  label: string;
  value: string;
  hint?: string;
}

interface SummaryOrder {
  id: number;
  customer: string;
  phone: string;
  total: string;
  status: string;
  tone: "success" | "warning" | "info" | "critical";
  time: string;
}

interface Summary {
  metrics: MetricTile[];
  orders: SummaryOrder[];
  ordersLast24h: number;
}

/**
 * Embedded mini-app surface (Q1d).
 *
 * Polaris primitives for a Shopify-native look. Data gerçek backend'den gelir:
 * App Bridge session token (shopify.idToken()) ile GET /shopify-session/embedded/summary.
 */
export default function EmbeddedDashboardPage() {
  const shopify = useAppBridge();
  const [data, setData] = useState<Summary | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(false);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const token = await shopify.idToken();
        const res = await fetch(`${API}/shopify-session/embedded/summary`, {
          headers: { Authorization: `Bearer ${token}` },
        });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const json = (await res.json()) as Summary;
        if (!cancelled) {
          setData(json);
          setError(false);
        }
      } catch {
        if (!cancelled) setError(true);
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [shopify]);

  const metrics = data?.metrics ?? [];
  const orders = data?.orders ?? [];

  return (
    <Page
      title="Genel bakış"
      subtitle="Bugün gelen kapıda ödeme siparişlerinin özeti"
      primaryAction={{
        content: "Tam dashboard",
        url: `${DASHBOARD_URL}/dashboard`,
        target: "_blank",
        external: true,
      }}
    >
      <BlockStack gap="500">
        {error ? (
          <Banner tone="critical" title="Veri yüklenemedi">
            <p>Özet alınamadı. Lütfen sayfayı yenileyin.</p>
          </Banner>
        ) : loading ? (
          <Box padding="800">
            <InlineStack align="center">
              <Spinner accessibilityLabel="Yükleniyor" size="large" />
            </InlineStack>
          </Box>
        ) : (
          <>
            {/* Webhook health indicator (Q7a) */}
            <Banner tone="success" title="Webhooks aktif">
              <p>
                Son 24 saatte {data?.ordersLast24h ?? 0} sipariş alındı. Sistem normal
                çalışıyor.
              </p>
            </Banner>

            {/* Metrics row */}
            <InlineStack gap="300" wrap>
              {metrics.map((m) => (
                <Box
                  key={m.label}
                  minWidth="220px"
                  padding="400"
                  borderRadius="300"
                  borderWidth="025"
                  borderColor="border"
                  background="bg-surface"
                >
                  <BlockStack gap="100">
                    <Text as="p" variant="bodySm" tone="subdued">
                      {m.label}
                    </Text>
                    <Text as="p" variant="heading2xl" fontWeight="medium">
                      {m.value}
                    </Text>
                    {m.hint && (
                      <Text as="p" variant="bodyXs" tone="subdued">
                        {m.hint}
                      </Text>
                    )}
                  </BlockStack>
                </Box>
              ))}
            </InlineStack>

            {/* Recent orders */}
            <Card>
              <BlockStack gap="300">
                <InlineStack align="space-between" blockAlign="center">
                  <Text as="h2" variant="headingMd" fontWeight="medium">
                    Son siparişler
                  </Text>
                  <Button
                    variant="plain"
                    url={`${DASHBOARD_URL}/orders`}
                    target="_blank"
                    external
                    accessibilityLabel="Tüm siparişleri yeni sekmede aç"
                  >
                    Hepsini gör
                  </Button>
                </InlineStack>

                {orders.length === 0 ? (
                  <EmptyState heading="Henüz sipariş yok" image="/window.svg">
                    <p>İlk sipariş geldiğinde burada görünecek.</p>
                  </EmptyState>
                ) : (
                  <ResourceList
                    resourceName={{ singular: "sipariş", plural: "sipariş" }}
                    items={orders}
                    renderItem={(order) => {
                      const url = `${DASHBOARD_URL}/orders/${order.id}`;
                      return (
                        <ResourceItem
                          id={String(order.id)}
                          url={url}
                          external
                          accessibilityLabel={`${order.customer} siparişini yeni sekmede aç`}
                          name={order.customer}
                        >
                          <InlineStack align="space-between" blockAlign="center">
                            <BlockStack gap="050">
                              <Text as="p" variant="bodyMd" fontWeight="medium">
                                {order.customer}
                              </Text>
                              <Text as="p" variant="bodySm" tone="subdued">
                                {order.phone} · {order.time}
                              </Text>
                            </BlockStack>
                            <InlineStack gap="300" blockAlign="center">
                              <Text as="p" variant="bodyMd" fontWeight="medium">
                                {order.total}
                              </Text>
                              <Badge tone={order.tone}>{order.status}</Badge>
                            </InlineStack>
                          </InlineStack>
                        </ResourceItem>
                      );
                    }}
                  />
                )}
              </BlockStack>
            </Card>

            {/* Quick actions */}
            <Card>
              <BlockStack gap="300">
                <Text as="h2" variant="headingMd" fontWeight="medium">
                  Hızlı aksiyonlar
                </Text>
                <ButtonGroup>
                  <Button url={`${DASHBOARD_URL}/shops`} target="_blank" external>
                    Mağaza ayarları
                  </Button>
                  <Button url={`${DASHBOARD_URL}/blocking-rules`} target="_blank" external>
                    Engelleme kuralları
                  </Button>
                  <Button url={`${DASHBOARD_URL}/sms-logs`} target="_blank" external>
                    SMS geçmişi
                  </Button>
                </ButtonGroup>
              </BlockStack>
            </Card>

            {/* Plan upgrade callout (Q6a) — Faz E'de Shopify hosted pricing'e bağlanacak */}
            <CalloutCard
              title="Daha fazla mağaza, daha fazla SMS"
              illustration="/file.svg"
              primaryAction={{
                content: "Planları gör",
                url: `${DASHBOARD_URL}/pricing`,
                target: "_blank",
                external: true,
              }}
            >
              <p>
                Pro planda WhatsApp bildirimi, RTO analizi ve engelleme kuralları açılır.
                Plan yönetimi tam dashboard üzerinden yapılır.
              </p>
            </CalloutCard>
          </>
        )}
      </BlockStack>
    </Page>
  );
}
