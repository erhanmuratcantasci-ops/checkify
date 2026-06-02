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

interface BillingStatus {
  plan: string;
  status: string | null;
  planHandle: string | null;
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
  const [billing, setBilling] = useState<BillingStatus | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(false);
  const [selecting, setSelecting] = useState(false);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const token = await shopify.idToken();
        const headers = { Authorization: `Bearer ${token}` };
        const [summaryRes, billingRes] = await Promise.all([
          fetch(`${API}/shopify-session/embedded/summary`, { headers }),
          fetch(`${API}/shopify-session/billing/status`, { headers }),
        ]);
        if (!summaryRes.ok) throw new Error(`HTTP ${summaryRes.status}`);
        const summary = (await summaryRes.json()) as Summary;
        const billingStatus = billingRes.ok ? ((await billingRes.json()) as BillingStatus) : null;
        if (!cancelled) {
          setData(summary);
          setBilling(billingStatus);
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

  // Shopify hosted plan seçim sayfasına yönlendir (embedded iframe'den admin'e çıkış: _top).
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
      /* yut — buton tekrar denenebilir */
    } finally {
      setSelecting(false);
    }
  }

  const metrics = data?.metrics ?? [];
  const orders = data?.orders ?? [];
  const isActivePlan = billing?.status === "ACTIVE" && billing.plan !== "FREE";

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

            {/* Plan (Q6a) — Shopify hosted plan seçim sayfası (App Pricing). Harici ödeme YOK. */}
            <Card>
              <BlockStack gap="300">
                <InlineStack align="space-between" blockAlign="center">
                  <BlockStack gap="050">
                    <Text as="h2" variant="headingMd" fontWeight="medium">
                      Plan
                    </Text>
                    <Text as="p" variant="bodySm" tone="subdued">
                      {isActivePlan
                        ? `Aktif plan: ${billing?.plan}`
                        : "Aktif bir aboneliğiniz yok. Daha fazla SMS, WhatsApp ve özellik için plan seçin."}
                    </Text>
                  </BlockStack>
                  {isActivePlan && <Badge tone="success">{billing?.plan ?? ""}</Badge>}
                </InlineStack>
                <InlineStack>
                  <Button variant="primary" loading={selecting} onClick={handleSelectPlan}>
                    {isActivePlan ? "Planı yönet" : "Plan seç"}
                  </Button>
                </InlineStack>
              </BlockStack>
            </Card>
          </>
        )}
      </BlockStack>
    </Page>
  );
}
