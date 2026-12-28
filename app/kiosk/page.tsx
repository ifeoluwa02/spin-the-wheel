"use client";

import { useEffect, useState } from "react";
import type { Campaign, Prize } from "@/types";
import {
  getCampaign,
  hasAlreadySpun,
  recordParticipant,
  generateVoucherCode,
  getEffectivePrizes,
  subscribeStoreInventory,
  subscribeCampaign,
  sanitizeCampaignForPublic,
} from "@/lib/campaign";
import { pickPrizeIndex } from "@/lib/pickPrize";
import {
  getGradientContrastColor,
  isLightColor,
  getAmbientGlowOpacity,
} from "@/lib/colors";
import { Loader2, MapPin, ChevronRight, RotateCcw, Search, X, Lock, Eye, EyeOff, Clock } from "lucide-react";
import RegistrationForm, { RegistrationValues } from "@/components/RegistrationForm";
import SpinWheel from "@/components/SpinWheel";
import WinnerModal from "@/components/WinnerModal";

type KioskStep = "loading" | "not-found" | "pick-store" | "pin-entry" | "register" | "wheel";

export default function KioskPage() {
  const [campaign, setCampaign] = useState<Campaign | null>(null);
  const [campaignSlug, setCampaignSlug] = useState("");
  const [step, setStep] = useState<KioskStep>("loading");

  // Store chosen for this session — persists across spins
  const [storeCode, setStoreCode] = useState("");
  const [storeName, setStoreName] = useState("");
  const [storeSearch, setStoreSearch] = useState("");
  const [storeInventory, setStoreInventory] = useState<Record<string, number>>({});

  // PIN gate state — set when a store with a PIN is selected
  const [pendingStore, setPendingStore] = useState<{ code: string; name: string } | null>(null);
  const [pinInput, setPinInput] = useState("");
  const [pinError, setPinError] = useState("");
  const [showPin, setShowPin] = useState(false);
  const [pinLoading, setPinLoading] = useState(false);

  // BA 1-Hour Session state
  const [baExpiresAt, setBaExpiresAt] = useState<number | null>(null);
  const [baTimeRemaining, setBaTimeRemaining] = useState("");

  // Per-spin participant state
  const [participant, setParticipant] = useState<RegistrationValues | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [regError, setRegError] = useState<string | null>(null);

  // Wheel state
  const [isSpinning, setIsSpinning] = useState(false);
  const [targetIndex, setTargetIndex] = useState<number | null>(null);
  const [spinningPrizes, setSpinningPrizes] = useState<Prize[] | null>(null);
  const [spinToken, setSpinToken] = useState(0);
  const [wonPrize, setWonPrize] = useState<Prize | null>(null);
  const [voucherCode, setVoucherCode] = useState("");

  // ── Boot: subscribe to live campaign ─────────────────────────────
  useEffect(() => {
    let campaignId = process.env.NEXT_PUBLIC_CAMPAIGN_ID || "";
    if (typeof window !== "undefined") {
      const params = new URLSearchParams(window.location.search);
      const qId = params.get("c");
      if (qId) campaignId = qId;
    }
    if (!campaignId) {
      setStep("not-found");
      return;
    }
    setCampaignSlug(campaignId);

    const unsub = subscribeCampaign(campaignId, (c) => {
      if (!c || !c.active || !c.prizes?.length) {
        setStep("not-found");
        return;
      }
      setCampaign(sanitizeCampaignForPublic(c));
      setStep((curr) => (curr === "loading" || curr === "not-found" ? (c.stores?.length ? "pick-store" : "register") : curr));
    });

    return () => unsub();
  }, []);

  // Listen to store inventory in real-time when store is selected
  useEffect(() => {
    if (!campaign?.id || !storeCode) {
      setStoreInventory({});
      return;
    }
    const unsub = subscribeStoreInventory(campaign.id, storeCode, (inv) => {
      setStoreInventory(inv?.claimedCounts || {});
    });
    return () => unsub();
  }, [campaign?.id, storeCode]);

  // Restore saved BA kiosk session from localStorage if still within 1 hour
  useEffect(() => {
    if (!campaignSlug) return;
    try {
      const raw = localStorage.getItem(`kiosk_ba_${campaignSlug}`);
      if (raw) {
        const saved = JSON.parse(raw);
        if (saved.expiresAt && Date.now() < saved.expiresAt && saved.code) {
          setStoreCode(saved.code);
          setStoreName(saved.name || saved.code);
          setBaExpiresAt(saved.expiresAt);
          setStep((curr) => (curr === "loading" || curr === "pick-store" ? "register" : curr));
        } else {
          localStorage.removeItem(`kiosk_ba_${campaignSlug}`);
        }
      }
    } catch {}
  }, [campaignSlug]);

  // Watchdog timer: enforces 1-hour BA token expiration and updates countdown
  useEffect(() => {
    if (!storeCode || !baExpiresAt) return;

    const checkTimer = () => {
      const diff = baExpiresAt - Date.now();
      if (diff <= 0) {
        // BA Session has expired after 1 hour!
        const expiredStoreCode = storeCode;
        const expiredStoreName = storeName;
        const storeObj = campaign?.stores?.find((s) => s.code === expiredStoreCode);

        try {
          localStorage.removeItem(`kiosk_ba_${campaignSlug}`);
        } catch {}

        setStoreCode("");
        setStoreName("");
        setBaExpiresAt(null);
        setBaTimeRemaining("");
        setIsSpinning(false);
        setSpinningPrizes(null);
        setParticipant(null);

        const requiresPin = Boolean(storeObj?.hasPin || storeObj?.pin || campaign?.adminPin);
        if (requiresPin) {
          setPendingStore({
            code: expiredStoreCode,
            name: expiredStoreName || expiredStoreCode,
          });
          setPinInput("");
          setPinError("⏱️ Your 1-hour BA session has expired. Please re-enter store PIN to resume.");
          setStep("pin-entry");
        } else {
          setStep("pick-store");
        }
      } else {
        const mins = Math.floor(diff / 60000);
        const secs = Math.floor((diff % 60000) / 1000);
        if (mins > 0) {
          setBaTimeRemaining(`${mins}m left`);
        } else {
          setBaTimeRemaining(`${secs}s left`);
        }
      }
    };

    checkTimer();
    const interval = setInterval(checkTimer, 1000);
    return () => clearInterval(interval);
  }, [storeCode, baExpiresAt, campaign, campaignSlug, storeName]);

  async function handleRefreshBaSession() {
    try {
      const res = await fetch("/api/auth/refresh", { method: "POST" });
      const data = await res.json();
      if (res.ok && data.success && data.expiresAt) {
        setBaExpiresAt(data.expiresAt);
        try {
          localStorage.setItem(
            `kiosk_ba_${campaignSlug}`,
            JSON.stringify({ code: storeCode, name: storeName, expiresAt: data.expiresAt })
          );
        } catch {}
      }
    } catch {
      // Local fallback extension
      const newExp = Date.now() + 60 * 60 * 1000;
      setBaExpiresAt(newExp);
      try {
        localStorage.setItem(
          `kiosk_ba_${campaignSlug}`,
          JSON.stringify({ code: storeCode, name: storeName, expiresAt: newExp })
        );
      } catch {}
    }
  }

  function handlePickStore(code: string, name: string, isProtected?: boolean) {
    setStoreSearch("");
    if (isProtected) {
      // Store has a dedicated PIN or campaign-wide PIN — show PIN entry gate first
      setPendingStore({ code, name });
      setPinInput("");
      setPinError("");
      setShowPin(false);
      setStep("pin-entry");
    } else {
      // No PIN configured — proceed directly to registration with 1-hour session
      const expiresAt = Date.now() + 60 * 60 * 1000;
      setStoreCode(code);
      setStoreName(name);
      setBaExpiresAt(expiresAt);
      try {
        localStorage.setItem(
          `kiosk_ba_${campaignSlug}`,
          JSON.stringify({ code, name, expiresAt })
        );
      } catch {}
      setStep("register");
    }
  }

  async function handlePinSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!pendingStore || !campaign) return;
    setPinLoading(true);
    setPinError("");

    try {
      const res = await fetch("/api/auth/ba-login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          campaignId: campaign.id,
          storeCode: pendingStore.code,
          pin: pinInput.trim(),
        }),
      });

      const data = await res.json();
      if (!res.ok || !data.success) {
        setPinError(data.error || "Incorrect PIN. Please try again.");
        setPinInput("");
        setPinLoading(false);
        return;
      }

      const expiresAt = data.expiresAt || Date.now() + 60 * 60 * 1000;
      setStoreCode(pendingStore.code);
      setStoreName(pendingStore.name);
      setBaExpiresAt(expiresAt);
      try {
        localStorage.setItem(
          `kiosk_ba_${campaignSlug}`,
          JSON.stringify({ code: pendingStore.code, name: pendingStore.name, expiresAt })
        );
      } catch {}
      setPendingStore(null);
      setPinInput("");
      setStep("register");
    } catch {
      setPinError("Connection error. Could not verify PIN. Please try again.");
    } finally {
      setPinLoading(false);
    }
  }

  async function handleRegister(values: RegistrationValues) {
    if (!campaign) return;
    setSubmitting(true);
    setRegError(null);
    try {
      if (campaign.oneSpinPerPhone) {
        const already = await hasAlreadySpun(campaign.id, values.phone);
        if (already) {
          setRegError("This phone number has already participated in this campaign.");
          setSubmitting(false);
          return;
        }
      }
      setParticipant(values);
      setStep("wheel");
    } catch {
      setRegError("Something went wrong. Please try again.");
    } finally {
      setSubmitting(false);
    }
  }

  const [spinError, setSpinError] = useState<string | null>(null);
  const [pendingResult, setPendingResult] = useState<{ prize: Prize; voucherCode: string } | null>(null);

  async function handleSpinClick() {
    if (!campaign || isSpinning || !participant) return;
    if (baExpiresAt && Date.now() >= baExpiresAt) {
      setSpinError("⏱️ Session expired after 1 hour. Please enter your PIN to continue.");
      return;
    }
    const effective = getEffectivePrizes(campaign, storeCode, storeInventory);
    if (!effective.length) {
      setSpinError("No prizes currently available for this store.");
      return;
    }

    setIsSpinning(true);
    setSpinError(null);

    try {
      const res = await fetch("/api/spin", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          campaignId: campaign.id,
          storeCode: storeCode || "",
          isKiosk: true,
          participant: {
            name: participant.name,
            firstName: participant.firstName || "",
            surname: participant.surname || "",
            phone: participant.phone,
            email: participant.email || "",
            ageRange: participant.ageRange || "",
            gender: participant.gender || "",
            storeName: storeName || "Kiosk",
            customAnswers: participant.customAnswers || {},
          },
        }),
      });

      const data = await res.json();
      if (!res.ok || !data.success) {
        setIsSpinning(false);
        setSpinError(data.error || "Failed to process spin. Please try again.");
        return;
      }

      const resolvedPrizes = (data.prizes && data.prizes.length > 0) ? data.prizes : effective;
      const resolvedTarget = (typeof data.targetIndex === "number" && data.targetIndex >= 0 && data.targetIndex < resolvedPrizes.length)
        ? data.targetIndex
        : resolvedPrizes.findIndex((p: Prize) => p.id === data.prize?.id);

      setSpinningPrizes(resolvedPrizes);
      setTargetIndex(resolvedTarget >= 0 ? resolvedTarget : 0);
      setPendingResult({ prize: data.prize, voucherCode: data.voucherCode });
      setSpinToken(Date.now());
    } catch {
      setIsSpinning(false);
      setSpinError("Connection error. Please check network connection.");
    }
  }

  function handleFinish(prize: Prize) {
    setIsSpinning(false);
    setSpinningPrizes(null);
    setTargetIndex(null);

    const finalPrize = pendingResult?.prize || prize;
    const finalCode = pendingResult?.voucherCode || "";

    setVoucherCode(finalCode);
    setWonPrize(finalPrize);
    setPendingResult(null);
  }

  // Resets to registration but keeps store selected
  function handleNextParticipant() {
    setWonPrize(null);
    setParticipant(null);
    setTargetIndex(null);
    setSpinningPrizes(null);
    setRegError(null);
    setSpinError(null);
    setPendingResult(null);
    setStep("register");
  }

  const gc = campaign?.gradientStart || campaign?.primaryColor || "#FF6B35";
  const g2 = campaign?.gradientEnd || campaign?.secondaryColor || "#00BFA6";
  const bgColor = campaign?.backgroundColor || "#070d14";
  const spinBtnTextColor = getGradientContrastColor(gc, g2);
  const nameHighlightColor = isLightColor(g2) ? "#ffffff" : g2;
  const orb1Opacity = getAmbientGlowOpacity(gc, 0.25);
  const orb2Opacity = getAmbientGlowOpacity(g2, 0.2);

  return (
    <div
      className="relative min-h-screen w-full flex flex-col items-center overflow-x-hidden"
      style={{
        background: `radial-gradient(circle at 15% 10%, ${gc}35 0%, transparent 45%), radial-gradient(circle at 85% 20%, ${g2}30 0%, transparent 45%), radial-gradient(circle at 50% 65%, ${gc}20 0%, transparent 50%), ${bgColor}`,
        fontFamily: "Inter, sans-serif",
      }}
    >
      {/* Ambient orbs */}
      <div className="fixed inset-0 pointer-events-none overflow-hidden">
        <div className="absolute -top-32 -left-32 w-96 h-96 rounded-full blur-[120px] animate-pulse" style={{ background: gc, opacity: orb1Opacity, animationDuration: "8s" }} />
        <div className="absolute top-1/3 -right-32 w-96 h-96 rounded-full blur-[120px] animate-pulse" style={{ background: g2, opacity: orb2Opacity, animationDuration: "10s" }} />
      </div>
      <div className="absolute inset-0 pointer-events-none opacity-[0.03]" style={{ backgroundImage: "linear-gradient(rgba(255,255,255,1) 1px, transparent 1px), linear-gradient(90deg, rgba(255,255,255,1) 1px, transparent 1px)", backgroundSize: "60px 60px" }} />

      {/* LOADING */}
      {step === "loading" && (
        <div className="flex-1 flex flex-col items-center justify-center gap-4 relative z-10">
          <div className="w-14 h-14 rounded-2xl flex items-center justify-center" style={{ background: `linear-gradient(135deg, ${gc}, ${g2})` }}>
            <Loader2 className="w-7 h-7 text-white animate-spin" />
          </div>
          <p className="text-sm font-bold" style={{ color: "rgba(255,255,255,0.4)" }}>Loading…</p>
        </div>
      )}

      {/* NOT FOUND */}
      {step === "not-found" && (
        <div className="flex-1 flex items-center justify-center p-6 relative z-10">
          <div className="rounded-3xl p-8 text-center space-y-4" style={{ background: "rgba(255,255,255,0.04)", border: "1px solid rgba(255,255,255,0.08)", backdropFilter: "blur(20px)" }}>
            <div className="text-5xl">📭</div>
            <h1 className="text-2xl font-black text-white" style={{ fontFamily: "Rubik, sans-serif" }}>Campaign Unavailable</h1>
            <p className="text-sm" style={{ color: "rgba(255,255,255,0.4)" }}>This promotional campaign is currently inactive.</p>
          </div>
        </div>
      )}

      {/* PICK STORE */}
      {step === "pick-store" && campaign && (() => {
        const query = storeSearch.trim().toLowerCase();
        // Only show stores that are active (active !== false)
        const activeStores = campaign.stores!.filter(s => s.active !== false);
        const visibleStores = query
          ? activeStores.filter(s =>
              s.name.toLowerCase().includes(query) ||
              (s.state && s.state.toLowerCase().includes(query)) ||
              (s.city && s.city.toLowerCase().includes(query)) ||
              (s.code && s.code.toLowerCase().includes(query))
            )
          : activeStores;
        return (
          <div className="relative z-10 w-full max-w-lg px-4 sm:px-6 py-10 flex flex-col items-center gap-6">
            {/* Brand header */}
            <div className="text-center space-y-3">
              {campaign.logoUrl ? (
                <img src={campaign.logoUrl} alt={campaign.name} className="h-16 w-auto mx-auto object-contain" style={{ filter: "drop-shadow(0 4px 16px rgba(0,0,0,0.5))" }} />
              ) : (
                <div className="w-16 h-16 rounded-2xl mx-auto flex items-center justify-center text-3xl" style={{ background: `linear-gradient(135deg, ${gc}, ${g2})` }}>🎯</div>
              )}
              <h1 className="text-2xl sm:text-3xl font-black text-white" style={{ fontFamily: "Rubik, sans-serif" }}>{campaign.name}</h1>
              <p className="text-sm font-medium text-white/60">Select your assigned store to begin</p>
              {storeCode && (
                <div className="pt-1">
                  <button
                    type="button"
                    onClick={() => setStep("register")}
                    className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-full text-xs font-bold transition-all hover:bg-white/10 cursor-pointer"
                    style={{ background: "rgba(255,255,255,0.08)", border: "1px solid rgba(255,255,255,0.18)", color: "rgba(255,255,255,0.85)" }}
                  >
                    ✕ Cancel & return to <span className="font-extrabold" style={{ color: gc }}>{storeName || storeCode}</span>
                  </button>
                </div>
              )}
            </div>

            {/* Search input */}
            <div className="w-full relative">
              <div className="absolute left-4 top-1/2 -translate-y-1/2 pointer-events-none">
                <Search className="w-5 h-5" style={{ color: storeSearch ? gc : "rgba(255,255,255,0.4)" }} />
              </div>
              <input
                type="text"
                placeholder="Search store name, city or state…"
                value={storeSearch}
                onChange={e => setStoreSearch(e.target.value)}
                autoComplete="off"
                className="w-full pl-12 pr-11 py-4 rounded-2xl text-base text-white placeholder:text-white/35 outline-none transition-all"
                style={{
                  background: "rgba(255,255,255,0.07)",
                  border: storeSearch ? `1.5px solid ${gc}` : "1.5px solid rgba(255,255,255,0.15)",
                  backdropFilter: "blur(16px)",
                  boxShadow: storeSearch ? `0 0 0 3px ${gc}25` : "none",
                }}
              />
              {storeSearch && (
                <button
                  onClick={() => setStoreSearch("")}
                  className="absolute right-3.5 top-1/2 -translate-y-1/2 p-1.5 rounded-full transition-all hover:opacity-80"
                  style={{ color: "rgba(255,255,255,0.6)" }}
                >
                  <X className="w-4 h-4" />
                </button>
              )}
            </div>

            {/* Store list */}
            <div className="w-full space-y-3 max-h-[60vh] overflow-y-auto pr-1">
              {visibleStores.length === 0 ? (
                <div className="py-12 text-center space-y-2">
                  <div className="text-4xl">🔍</div>
                  <p className="text-base font-bold text-white">No stores found</p>
                  <p className="text-xs text-white/50">Try a different search term or check spelling</p>
                  <button onClick={() => setStoreSearch("")} className="mt-2 text-xs font-bold transition-all hover:opacity-80 underline underline-offset-4" style={{ color: gc }}>Clear search</button>
                </div>
              ) : visibleStores.map((s) => {
                // Highlight matched text
                function highlight(text: string) {
                  if (!query || !text.toLowerCase().includes(query)) return <span>{text}</span>;
                  const idx = text.toLowerCase().indexOf(query);
                  return (
                    <span>
                      {text.slice(0, idx)}
                      <mark style={{ background: `${gc}55`, color: "#ffffff", borderRadius: "3px", padding: "0 2px" }}>{text.slice(idx, idx + query.length)}</mark>
                      {text.slice(idx + query.length)}
                    </span>
                  );
                }
                const isProtected = Boolean(s.hasPin || s.pin);
                return (
                  <button
                    key={s.id || s.code}
                    onClick={() => { handlePickStore(s.code, s.name, isProtected); }}
                    className="w-full flex items-center justify-between p-4 sm:p-5 rounded-2xl text-left transition-all duration-200 hover:scale-[1.015] active:scale-[0.985] cursor-pointer"
                    style={{
                      background: "rgba(255,255,255,0.06)",
                      border: "1.5px solid rgba(255,255,255,0.12)",
                      backdropFilter: "blur(16px)",
                    }}
                    onMouseEnter={e => { e.currentTarget.style.borderColor = `${gc}90`; e.currentTarget.style.background = "rgba(255,255,255,0.09)"; }}
                    onMouseLeave={e => { e.currentTarget.style.borderColor = "rgba(255,255,255,0.12)"; e.currentTarget.style.background = "rgba(255,255,255,0.06)"; }}
                  >
                    <div className="flex items-center gap-3.5 min-w-0 pr-2">
                      <div className="w-11 h-11 rounded-xl flex items-center justify-center shrink-0 shadow-md" style={{ background: `${gc}25`, border: `1.5px solid ${gc}50` }}>
                        <MapPin className="w-5 h-5" style={{ color: gc }} />
                      </div>
                      <div className="min-w-0">
                        <p className="text-base sm:text-[17px] font-bold text-white tracking-tight leading-snug truncate">{highlight(s.name)}</p>
                        {(s.state || s.city || s.code) && (
                          <div className="flex items-center flex-wrap gap-1.5 mt-1.5">
                            {(s.state || s.city) && (
                              <span
                                className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-md text-xs font-bold text-white tracking-wide"
                                style={{
                                  background: "rgba(255,255,255,0.12)",
                                  border: "1px solid rgba(255,255,255,0.22)",
                                }}
                              >
                                {s.city ? highlight(s.city) : null}
                                {s.city && s.state ? <span className="opacity-40">•</span> : null}
                                {s.state ? <span className="font-extrabold">{highlight(s.state)}</span> : null}
                              </span>
                            )}
                            {s.code && (
                              <span
                                className="inline-flex items-center px-2 py-0.5 rounded-md text-[11px] font-mono font-bold tracking-wider uppercase text-white/80"
                                style={{
                                  background: "rgba(0,0,0,0.35)",
                                  border: "1px solid rgba(255,255,255,0.15)",
                                }}
                              >
                                #{highlight(s.code)}
                              </span>
                            )}
                          </div>
                        )}
                      </div>
                    </div>
                    <div className="flex items-center gap-2 shrink-0 ml-2">
                      {isProtected && (
                        <span
                          className="flex items-center gap-1 px-2.5 py-1 rounded-lg text-[10px] font-black uppercase tracking-wider text-white"
                          style={{ background: `${gc}25`, border: `1px solid ${gc}60` }}
                        >
                          <Lock className="w-3 h-3 text-amber-300" /> PIN
                        </span>
                      )}
                      <ChevronRight className="w-5 h-5 text-white/40" />
                    </div>
                  </button>
                );
              })}
            </div>

            {/* Result count hint */}
            {query && visibleStores.length > 0 && (
              <p className="text-xs font-bold text-white/40">
                {visibleStores.length} store{visibleStores.length !== 1 ? "s" : ""} match
              </p>
            )}
          </div>
        );
      })()}

      {/* PIN ENTRY */}
      {step === "pin-entry" && campaign && pendingStore && (
        <div className="relative z-10 w-full max-w-sm px-5 flex flex-col items-center justify-center gap-6 py-12">
          {/* Brand header */}
          <div className="text-center space-y-3">
            {campaign.logoUrl ? (
              <img src={campaign.logoUrl} alt={campaign.name} className="h-14 w-auto mx-auto object-contain" style={{ filter: "drop-shadow(0 4px 16px rgba(0,0,0,0.5))" }} />
            ) : (
              <div className="w-14 h-14 rounded-2xl mx-auto flex items-center justify-center text-3xl" style={{ background: `linear-gradient(135deg, ${gc}, ${g2})` }}>🎯</div>
            )}
            <div>
              <h1 className="text-xl font-black text-white" style={{ fontFamily: "Rubik, sans-serif" }}>{campaign.name}</h1>
              <div className="inline-flex items-center gap-1.5 mt-1.5 px-3 py-1 rounded-full text-[11px] font-bold" style={{ background: `${gc}18`, border: `1px solid ${gc}35`, color: gc }}>
                <MapPin className="w-3 h-3" /> {pendingStore.name}
              </div>
            </div>
          </div>

          {/* PIN card */}
          <form
            onSubmit={handlePinSubmit}
            className="w-full rounded-3xl p-7 space-y-5"
            style={{
              background: `linear-gradient(180deg, rgba(255,255,255,0.06), ${gc}0a), rgba(10,18,30,0.75)`,
              backdropFilter: "blur(24px)",
              border: `1px solid ${gc}30`,
              boxShadow: `0 24px 60px rgba(0,0,0,0.5), 0 0 40px ${gc}15, inset 0 1px 0 rgba(255,255,255,0.12)`,
            }}
          >
            <div className="h-1 w-16 rounded-full mx-auto" style={{ background: `linear-gradient(90deg, ${gc}, ${g2})` }} />

            {/* Lock icon + heading */}
            <div className="flex flex-col items-center gap-3 text-center">
              <div className="w-14 h-14 rounded-2xl flex items-center justify-center" style={{ background: `${gc}20`, border: `1px solid ${gc}40` }}>
                <Lock className="w-7 h-7" style={{ color: gc }} />
              </div>
              <div>
                <h2 className="text-lg font-black text-white" style={{ fontFamily: "Rubik, sans-serif" }}>Store PIN Required</h2>
                <p className="text-xs mt-1" style={{ color: "rgba(255,255,255,0.45)" }}>
                  Enter the PIN for <strong style={{ color: "rgba(255,255,255,0.75)" }}>{pendingStore.name}</strong> to continue
                </p>
              </div>
            </div>

            {/* PIN input */}
            <div className="relative">
              <input
                id="kiosk-pin-input"
                type={showPin ? "text" : "password"}
                inputMode="numeric"
                maxLength={10}
                value={pinInput}
                onChange={e => { setPinInput(e.target.value); setPinError(""); }}
                placeholder="Enter PIN"
                autoFocus
                autoComplete="off"
                className="w-full px-5 pr-12 py-4 rounded-2xl text-center text-xl font-black text-white tracking-[0.3em] outline-none transition-all"
                style={{
                  background: "rgba(255,255,255,0.06)",
                  border: pinError ? "1px solid rgba(239,68,68,0.6)" : `1px solid ${gc}50`,
                  boxShadow: pinError ? "0 0 0 3px rgba(239,68,68,0.12)" : `0 0 0 3px ${gc}18`,
                  letterSpacing: "0.3em",
                }}
              />
              <button
                type="button"
                tabIndex={-1}
                onClick={() => setShowPin(v => !v)}
                className="absolute right-4 top-1/2 -translate-y-1/2 p-1 transition-all hover:opacity-70"
                style={{ color: "rgba(255,255,255,0.35)" }}
              >
                {showPin ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
              </button>
            </div>

            {/* Error message */}
            {pinError && (
              <p className="text-red-400 text-xs font-semibold text-center px-2 py-1.5 rounded-xl bg-red-950/40 border border-red-500/20">
                🔒 {pinError}
              </p>
            )}

            {/* Submit button */}
            <button
              type="submit"
              disabled={!pinInput.trim() || pinLoading}
              className="w-full py-4 rounded-2xl font-black text-base transition-all active:scale-[0.97] disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer"
              style={{
                background: `linear-gradient(135deg, ${gc}, ${g2})`,
                color: "#fff",
                boxShadow: `0 8px 24px ${gc}45`,
                fontFamily: "Rubik, sans-serif",
              }}
            >
              {pinLoading ? (
                <><Loader2 className="w-4 h-4 animate-spin inline mr-2" />Verifying…</>
              ) : (
                <>Confirm PIN →</>
              )}
            </button>
          </form>

          {/* Back link */}
          <button
            onClick={() => { setPendingStore(null); setPinInput(""); setPinError(""); setStep("pick-store"); }}
            className="text-xs font-bold transition-all hover:opacity-80"
            style={{ color: "rgba(255,255,255,0.3)" }}
          >
            ← Back to store list
          </button>
        </div>
      )}

      {/* REGISTER */}
      {step === "register" && campaign && (
        <>
          <header className="relative z-10 w-full max-w-sm px-5 pt-10 pb-4 flex flex-col items-center gap-3 text-center">
            {campaign.logoUrl ? (
              <div className="p-2.5 rounded-2xl bg-white/[0.04] border border-white/10">
                <img src={campaign.logoUrl} alt={campaign.name} className="h-14 w-auto object-contain max-w-[180px]" />
              </div>
            ) : (
              <div className="w-14 h-14 rounded-2xl flex items-center justify-center text-3xl" style={{ background: `linear-gradient(135deg, ${gc}, ${g2})` }}>🎯</div>
            )}
            <h1 className="text-2xl font-black text-white" style={{ fontFamily: "Rubik, sans-serif" }}>{campaign.name}</h1>
            {storeName && (
              <div className="flex items-center justify-center gap-2 flex-wrap">
                <div className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-[11px] font-bold" style={{ background: `${gc}18`, border: `1px solid ${gc}35`, color: gc }}>
                  <MapPin className="w-3 h-3" /> {storeName}
                </div>
                {baTimeRemaining && (
                  <button
                    type="button"
                    onClick={handleRefreshBaSession}
                    title="Click to refresh BA session for another 1 hour"
                    className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[10px] font-mono font-bold bg-white/5 border border-white/10 hover:border-teal-500/30 text-white/60 hover:text-teal-300 transition-all cursor-pointer"
                  >
                    <Clock className="w-2.5 h-2.5 text-teal-400" />
                    <span>{baTimeRemaining}</span>
                    <span className="text-[8px] opacity-60">↻</span>
                  </button>
                )}
              </div>
            )}
            <p className="text-xs" style={{ color: "rgba(255,255,255,0.5)" }}>{campaign.welcomeMessage}</p>
          </header>
          <main className="relative z-10 w-full max-w-sm px-5 pb-12 flex-1 flex flex-col justify-center">
            <div
              className="rounded-3xl p-6 space-y-5"
              style={{ background: `linear-gradient(180deg, rgba(255,255,255,0.06), ${gc}0a), rgba(10,18,30,0.75)`, backdropFilter: "blur(24px)", border: `1px solid ${gc}30`, boxShadow: `0 24px 60px rgba(0,0,0,0.5), 0 0 40px ${gc}15, inset 0 1px 0 rgba(255,255,255,0.12)` }}
            >
              <div className="h-1 w-16 rounded-full mx-auto" style={{ background: `linear-gradient(90deg, ${gc}, ${g2})` }} />
              <div>
                <h2 className="text-lg font-black text-white" style={{ fontFamily: "Rubik, sans-serif" }}>Enter Your Details</h2>
                <p className="text-xs mt-1" style={{ color: "rgba(255,255,255,0.4)" }}>Register to spin the wheel for instant prizes.</p>
              </div>
              <RegistrationForm
                onSubmit={handleRegister}
                submitting={submitting}
                error={regError}
                accentColor={campaign.primaryColor || gc}
                secondaryColor={campaign.secondaryColor || g2}
                formConfig={campaign.formConfig}
              />
            </div>
            {campaign.stores && campaign.stores.length > 0 && (
              <button
                onClick={() => {
                  try {
                    localStorage.removeItem(`kiosk_ba_${campaignSlug}`);
                  } catch {}
                  setStoreCode("");
                  setStoreName("");
                  setBaExpiresAt(null);
                  setBaTimeRemaining("");
                  setPendingStore(null);
                  setPinInput("");
                  setPinError("");
                  setStep("pick-store");
                }}
                className="mt-4 w-full text-center text-xs font-bold transition-all hover:opacity-80 cursor-pointer"
                style={{ color: "rgba(255,255,255,0.3)" }}
              >
                ← Change store
              </button>
            )}
          </main>
        </>
      )}

      {/* WHEEL */}
      {step === "wheel" && campaign && participant && (
        <>
          <header className="relative z-10 w-full max-w-sm px-5 pt-10 pb-2 text-center space-y-2">
            <p className="text-lg font-black text-white" style={{ fontFamily: "Rubik, sans-serif" }}>
              Welcome, <span style={{ color: nameHighlightColor }}>{participant.name}</span>! 👋
            </p>
            {storeName && (
              <div className="flex items-center justify-center gap-2 flex-wrap">
                <div className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-[11px] font-bold" style={{ background: `${gc}18`, border: `1px solid ${gc}35`, color: gc }}>
                  <MapPin className="w-3 h-3" /> {storeName}
                </div>
                {baTimeRemaining && (
                  <button
                    type="button"
                    onClick={handleRefreshBaSession}
                    title="Click to refresh BA session for another 1 hour"
                    className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[10px] font-mono font-bold bg-white/5 border border-white/10 hover:border-teal-500/30 text-white/60 hover:text-teal-300 transition-all cursor-pointer"
                  >
                    <Clock className="w-2.5 h-2.5 text-teal-400" />
                    <span>{baTimeRemaining}</span>
                    <span className="text-[8px] opacity-60">↻</span>
                  </button>
                )}
              </div>
            )}
            <p className="text-xs font-semibold" style={{ color: "rgba(255,255,255,0.5)" }}>
              {isSpinning ? "The wheel is spinning…" : "Tap the button below to spin for rewards!"}
            </p>
          </header>
          <main className="relative z-10 w-full max-w-sm px-4 pb-12 flex-1 flex flex-col items-center justify-center gap-6">
            <div className="relative flex items-center justify-center">
              <div className="absolute inset-0 rounded-full blur-3xl opacity-30 pointer-events-none" style={{ background: `radial-gradient(circle, ${gc}, ${g2})` }} />
              <SpinWheel
                prizes={spinningPrizes || getEffectivePrizes(campaign, storeCode, storeInventory)}
                targetIndex={targetIndex}
                spinToken={spinToken}
                onFinish={handleFinish}
                accentColor={campaign.primaryColor || gc}
                logoUrl={campaign.logoUrl}
              />
            </div>
            <button
              onClick={handleSpinClick}
              disabled={isSpinning}
              className="w-full max-w-[290px] flex items-center justify-center gap-2.5 py-4 rounded-2xl font-black text-base transition-all hover:opacity-95 active:scale-[0.97] disabled:opacity-50 disabled:cursor-not-allowed shadow-2xl cursor-pointer"
              style={{ background: `linear-gradient(135deg, ${gc}, ${g2})`, color: spinBtnTextColor, boxShadow: `0 12px 32px ${gc}50, 0 4px 12px ${g2}40`, fontFamily: "Rubik, sans-serif" }}
            >
              {isSpinning ? <><Loader2 className="w-5 h-5 animate-spin" /> Spinning…</> : <>🎡 Spin the Wheel!</>}
            </button>
            {spinError && (
              <p className="text-red-400 text-xs font-semibold text-center max-w-[290px] px-2 py-1 rounded-lg bg-red-950/40 border border-red-500/20">
                {spinError}
              </p>
            )}
            <button onClick={() => { setParticipant(null); setStep("register"); }} className="text-xs font-bold transition-all hover:opacity-80" style={{ color: "rgba(255,255,255,0.25)" }}>
              <RotateCcw className="w-3 h-3 inline mr-1" />Back to registration
            </button>
          </main>
        </>
      )}

      {/* WINNER MODAL — resets to registration, not store picker */}
      {wonPrize && campaign && participant && (
        <WinnerModal
          prize={wonPrize}
          participantName={participant.name}
          voucherCode={voucherCode}
          campaignName={campaign.name}
          subTitle={campaign.subTitle}
          accentColor={campaign.primaryColor || gc}
          secondaryColor={campaign.secondaryColor || g2}
          backgroundColor={campaign.backgroundColor || bgColor}
          onClose={handleNextParticipant}
        />
      )}
    </div>
  );
}
