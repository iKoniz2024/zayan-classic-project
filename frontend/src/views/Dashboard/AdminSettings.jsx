"use client";

import { useState, useRef, useEffect } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import toast from "react-hot-toast";
import { Settings, Upload, Camera, Loader2, X, Plus, Trash2 } from "lucide-react";
import { getAdminSettings, updateSettings, testMetaCapi } from "@/services/settings.api";
import { Button } from "@/components/ui/Button";
import Input from "@/components/ui/Input";
import { Helmet } from "react-helmet-async";
import useSettings from "@/hooks/useSettings";

import { compressImage } from "@/utils/compressImage";

const toBase64 = (file) => compressImage(file);

export default function AdminSettings({ children }) {
  const { siteName: settingsName } = useSettings();
  const queryClient = useQueryClient();
  const { isLoading, data } = useQuery({
    queryKey: ["adminSettings"],
    queryFn: getAdminSettings,
  });

  const [siteName, setSiteName] = useState("");
  const [siteNameEdited, setSiteNameEdited] = useState(false);
  const [logoFile, setLogoFile] = useState(null);
  const [logoPreview, setLogoPreview] = useState("");
  const [logoDrag, setLogoDrag] = useState(false);
  const logoInputRef = useRef(null);
  const [contactEmail, setContactEmail] = useState("");
  const [contactPhone, setContactPhone] = useState("");
  const [address, setAddress] = useState("");
  const [googleMapLink, setGoogleMapLink] = useState("");
  const [facebookUrl, setFacebookUrl] = useState("");
  const [instagramUrl, setInstagramUrl] = useState("");
  const [tiktokUrl, setTiktokUrl] = useState("");
  const [youtubeUrl, setYoutubeUrl] = useState("");
  const [emailEdited, setEmailEdited] = useState(false);
  const [phoneEdited, setPhoneEdited] = useState(false);
  const [addressEdited, setAddressEdited] = useState(false);
  const [mapEdited, setMapEdited] = useState(false);
  const [fbEdited, setFbEdited] = useState(false);
  const [instaEdited, setInstaEdited] = useState(false);
  const [tiktokEdited, setTiktokEdited] = useState(false);
  const [ytEdited, setYtEdited] = useState(false);
  const [gtmId, setGtmId] = useState("");

  const [metaPixelsList, setMetaPixelsList] = useState([]);
  const [isPixelsLoaded, setIsPixelsLoaded] = useState(false);

  const displaySiteName = siteNameEdited ? siteName : (data?.siteName || "");
  const displayLogo = logoPreview || data?.logo || "";
  const displayEmail = emailEdited ? contactEmail : (data?.contactEmail || "");
  const displayPhone = phoneEdited ? contactPhone : (data?.contactPhone || "");
  const displayAddress = addressEdited ? address : (data?.address || "");
  const displayGoogleMapLink = mapEdited ? googleMapLink : (data?.googleMapLink || "");
  const displayFacebookUrl = fbEdited ? facebookUrl : (data?.facebookUrl || "");
  const displayInstagramUrl = instaEdited ? instagramUrl : (data?.instagramUrl || "");
  const displayTiktokUrl = tiktokEdited ? tiktokUrl : (data?.tiktokUrl || "");
  const displayYoutubeUrl = ytEdited ? youtubeUrl : (data?.youtubeUrl || "");

  useEffect(() => {
    if (data && !isPixelsLoaded) {
      if (data.gtmId) {
        setGtmId(data.gtmId);
      }
      if (Array.isArray(data.metaPixels) && data.metaPixels.length > 0) {
        setMetaPixelsList(
          data.metaPixels.map((p) => ({
            name: p.name || "",
            pixelId: p.pixelId || "",
            accessToken: "",
            testEventCode: p.testEventCode || "",
            hasAccessToken: Boolean(p.hasAccessToken),
            accessTokenMasked: p.accessTokenMasked || "",
            clearAccessToken: false,
            clearTestEventCode: false,
          }))
        );
      } else if (data.metaPixelId) {
        setMetaPixelsList(
          data.metaPixelId.split(",").map((id, idx) => ({
            name: `Pixel ${idx + 1}`,
            pixelId: id.trim(),
            accessToken: "",
            testEventCode: data.metaTestEventCode || "",
            hasAccessToken: Boolean(data.hasMetaAccessToken),
            accessTokenMasked: data.metaAccessTokenMasked || "",
            clearAccessToken: false,
            clearTestEventCode: false,
          }))
        );
      } else {
        setMetaPixelsList([]);
      }
      setIsPixelsLoaded(true);
    }
  }, [data, isPixelsLoaded]);

  const handleAddPixel = () => {
    setMetaPixelsList((prev) => [
      ...prev,
      {
        name: "",
        pixelId: "",
        accessToken: "",
        testEventCode: "",
        hasAccessToken: false,
        accessTokenMasked: "",
        clearAccessToken: false,
        clearTestEventCode: false,
      },
    ]);
  };

  const handlePixelChange = (index, field, value) => {
    setMetaPixelsList((prev) =>
      prev.map((item, idx) => {
        if (idx !== index) return item;
        const next = { ...item, [field]: value };
        if (field === "accessToken" && String(value).trim()) {
          next.clearAccessToken = false;
        }
        if (field === "testEventCode" && String(value).trim()) {
          next.clearTestEventCode = false;
        }
        return next;
      })
    );
  };

  const handleClearPixelToken = (index) => {
    setMetaPixelsList((prev) =>
      prev.map((item, idx) =>
        idx === index
          ? { ...item, accessToken: "", hasAccessToken: false, accessTokenMasked: "", clearAccessToken: true }
          : item
      )
    );
  };

  const handleClearPixelTestCode = (index) => {
    setMetaPixelsList((prev) =>
      prev.map((item, idx) =>
        idx === index
          ? { ...item, testEventCode: "", clearTestEventCode: true }
          : item
      )
    );
  };

  const handleRemovePixel = (index) => {
    setMetaPixelsList((prev) => prev.filter((_, idx) => idx !== index));
  };

  const handleSiteNameChange = (e) => {
    setSiteNameEdited(true);
    setSiteName(e.target.value);
  };

  const mutation = useMutation({
    mutationFn: updateSettings,
    onSuccess: (res) => {
      toast.success("Settings updated successfully");
      const updatedData = res?.data || res;
      queryClient.setQueryData(["adminSettings"], updatedData);
      queryClient.invalidateQueries({ queryKey: ["adminSettings"] });
      queryClient.invalidateQueries({ queryKey: ["settings"] });
      setSiteNameEdited(false);
      setEmailEdited(false);
      setPhoneEdited(false);
      setAddressEdited(false);
      setMapEdited(false);
      setFbEdited(false);
      setInstaEdited(false);
      setTiktokEdited(false);
      setYtEdited(false);
      if (updatedData?.gtmId !== undefined) {
        setGtmId(updatedData.gtmId);
      }
      if (Array.isArray(updatedData?.metaPixels)) {
        setMetaPixelsList(
          updatedData.metaPixels.map((p) => ({
            name: p.name || "",
            pixelId: p.pixelId || "",
            accessToken: "",
            testEventCode: p.testEventCode || "",
            hasAccessToken: Boolean(p.hasAccessToken),
            accessTokenMasked: p.accessTokenMasked || "",
            clearAccessToken: false,
            clearTestEventCode: false,
          }))
        );
      }
      if (res?.data?.logo || res?.logo) {
        setLogoPreview(res?.data?.logo || res?.logo);
        setLogoFile(null);
      }
    },
    onError: (err) => {
      toast.error(err?.response?.data?.message || "Failed to update settings");
    },
  });

  const testCapiMutation = useMutation({
    mutationFn: testMetaCapi,
    onSuccess: (res) => {
      if (res?.ok) {
        toast.success(res.message || "Meta CAPI test event sent successfully!");
      } else {
        toast.error(res?.message || "Meta CAPI test event failed");
      }
    },
    onError: (err) => {
      toast.error(err?.response?.data?.message || "Failed to run Meta CAPI test");
    },
  });

  const formatFileSize = (bytes) => {
    if (bytes < 1024) return bytes + " B";
    if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1) + " KB";
    return (bytes / (1024 * 1024)).toFixed(1) + " MB";
  };

  const handleLogoChange = (file) => {
    if (!file) return;
    if (!file.type.startsWith("image/")) {
      toast.error("Please select an image file");
      return;
    }
    setLogoFile(file);
    setLogoPreview(URL.createObjectURL(file));
  };

  const handleSubmit = async (e) => {
    e.preventDefault();
    const hasSiteName = displaySiteName.trim().length > 0;
    const hasLogo = displayLogo && displayLogo.length > 0;

    if (!hasSiteName && !hasLogo) {
      toast.error("Please enter a site name and upload a logo");
      return;
    }
    if (!hasSiteName) {
      toast.error("Please enter a site name");
      return;
    }
    if (!hasLogo) {
      toast.error("Please upload a logo");
      return;
    }

    let logo = displayLogo;
    if (logoFile) {
      logo = await toBase64(logoFile);
    }

    const validPixels = metaPixelsList.map((item) => ({
      name: item.name ? item.name.trim() : "",
      pixelId: item.pixelId ? item.pixelId.trim() : "",
      accessToken: item.accessToken ? item.accessToken.trim() : "",
      testEventCode: item.testEventCode ? item.testEventCode.trim() : "",
      clearAccessToken: Boolean(item.clearAccessToken),
      clearTestEventCode: Boolean(item.clearTestEventCode),
    }));

    const legacyPixelIdStr = validPixels
      .map((item) => item.pixelId)
      .filter((id) => /^\d+$/.test(id))
      .join(",");

    const primaryAccessToken = validPixels.find((p) => p.accessToken)?.accessToken || "";
    const primaryTestCode = validPixels.find((p) => p.testEventCode)?.testEventCode || "";

    mutation.mutate({
      siteName: displaySiteName,
      logo,
      contactEmail: displayEmail,
      contactPhone: displayPhone,
      address: displayAddress,
      googleMapLink: displayGoogleMapLink,
      facebookUrl: displayFacebookUrl,
      instagramUrl: displayInstagramUrl,
      tiktokUrl: displayTiktokUrl,
      youtubeUrl: displayYoutubeUrl,
      metaPixelId: legacyPixelIdStr,
      metaAccessToken: primaryAccessToken,
      metaTestEventCode: primaryTestCode,
      clearMetaAccessToken: validPixels.length > 0 && validPixels.every((p) => p.clearAccessToken),
      clearMetaTestEventCode: validPixels.length > 0 && validPixels.every((p) => p.clearTestEventCode),
      metaPixels: validPixels,
      gtmId: gtmId.trim(),
    });
  };

  if (isLoading) {
    return (
      <div className="flex items-center justify-center py-20">
        <Loader2 className="size-6 animate-spin text-muted-foreground" />
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <Helmet>
        <title>{`Settings | ${settingsName}`}</title>
      </Helmet>

      <div className="flex items-center gap-3">
        <Settings className="size-6 text-foreground" />
        <h1 className="text-2xl font-bold tracking-tight text-foreground">Site Settings</h1>
      </div>

      <form
        onSubmit={handleSubmit}
        className="w-full max-w-full overflow-hidden space-y-6 rounded-xl border border-border bg-card p-4 sm:p-6 shadow-sm"
      >
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4 sm:gap-6">
          <div>
            <label className="mb-1 block text-sm font-medium text-foreground">Site Name</label>
            <Input
              value={displaySiteName}
              onChange={handleSiteNameChange}
              autoComplete="organization"
              placeholder={settingsName}
            />
          </div>

          <div>
            <label className="mb-1 block text-sm font-medium text-foreground">Contact Email</label>
            <Input
              value={displayEmail}
              onChange={(e) => { setEmailEdited(true); setContactEmail(e.target.value); }}
              type="email"
              autoComplete="email"
              placeholder="info@example.com"
            />
          </div>

          <div>
            <label className="mb-1 block text-sm font-medium text-foreground">Contact Phone</label>
            <Input
              value={displayPhone}
              onChange={(e) => { setPhoneEdited(true); setContactPhone(e.target.value); }}
              type="tel"
              autoComplete="tel"
              placeholder="+880 1XXXXXXXXX"
            />
          </div>

          <div>
            <label className="mb-1 block text-sm font-medium text-foreground">Address</label>
            <Input
              value={displayAddress}
              onChange={(e) => { setAddressEdited(true); setAddress(e.target.value); }}
              autoComplete="street-address"
              placeholder="Dhaka, Bangladesh"
            />
          </div>

          <div className="md:col-span-2">
            <label className="mb-1 block text-sm font-medium text-foreground">Logo</label>
            <input
              ref={logoInputRef}
              type="file"
              accept="image/*"
              className="hidden"
              onChange={(e) => {
                const file = e.target.files?.[0];
                if (file) handleLogoChange(file);
                e.target.value = "";
              }}
            />
            <div
              onClick={() => logoInputRef.current?.click()}
              onDragOver={(e) => { e.preventDefault(); setLogoDrag(true); }}
              onDragLeave={() => setLogoDrag(false)}
              onDrop={(e) => {
                e.preventDefault();
                setLogoDrag(false);
                const file = e.dataTransfer.files?.[0];
                if (file) handleLogoChange(file);
              }}
              className={`cursor-pointer rounded-xl border-2 border-dashed p-4 sm:p-5 transition-all duration-200 hover:border-primary/50 hover:bg-primary/5 ${logoDrag ? "border-primary bg-primary/10 scale-[1.01]" : "border-border"}`}
            >
              {displayLogo ? (
                <div className="flex flex-col sm:flex-row items-start sm:items-center gap-3 sm:gap-4">
                  <div className="relative">
                    <img
                      src={displayLogo}
                      alt="Logo"
                      className="h-14 w-14 sm:h-16 sm:w-16 rounded-xl object-contain ring-2 ring-border"
                    />
                    <div className="absolute -right-1.5 -top-1.5 flex size-5 items-center justify-center rounded-full bg-primary text-primary-foreground">
                      <Camera className="size-3" />
                    </div>
                  </div>
                  <div className="flex-1 min-w-0">
                    <p className="text-sm font-medium text-foreground">Change logo</p>
                    {logoFile && (
                      <p className="text-xs text-muted-foreground">{formatFileSize(logoFile.size)}</p>
                    )}
                    <p className="text-xs text-muted-foreground">JPEG, PNG, WebP, SVG, GIF, AVIF</p>
                  </div>
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      setLogoFile(null);
                      setLogoPreview("");
                      if (logoInputRef.current) logoInputRef.current.value = "";
                    }}
                    className="flex size-8 shrink-0 items-center justify-center rounded-lg border border-border text-muted-foreground transition-colors hover:bg-destructive/10 hover:text-destructive self-end sm:self-center"
                  >
                    <X className="size-4" />
                  </button>
                </div>
              ) : (
                <div className="flex flex-col items-center gap-3 py-4">
                  <div className={`flex size-16 items-center justify-center rounded-xl transition-colors ${logoDrag ? "bg-primary/20 text-primary" : "bg-muted text-muted-foreground"}`}>
                    <Upload className="size-7" />
                  </div>
                  <div className="text-center">
                    <p className="text-sm font-medium text-foreground">Click to upload logo</p>
                    <p className="mt-0.5 text-xs text-muted-foreground">JPEG, PNG, WebP, SVG, GIF, AVIF</p>
                    <p className="mt-1.5 text-xs text-primary">or drag & drop</p>
                  </div>
                </div>
              )}
            </div>
          </div>

          <div className="md:col-span-2">
            <label className="mb-1 block text-sm font-medium text-foreground">Google Maps Link</label>
            <Input
              value={displayGoogleMapLink}
              onChange={(e) => { setMapEdited(true); setGoogleMapLink(e.target.value); }}
              placeholder="https://www.google.com/maps/embed?..."
            />
            <p className="mt-1 text-xs text-muted-foreground">Go to Google Maps → Share → Embed a map → Copy the embed URL (starts with https://www.google.com/maps/embed)</p>
          </div>
        </div>

        <div className="border-t border-border pt-6 space-y-4">
          <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3">
            <div className="min-w-0">
              <h3 className="text-sm sm:text-base font-semibold text-foreground">Meta Pixel Manager (Facebook Pixel)</h3>
              <p className="text-xs text-muted-foreground">Add and manage multiple Meta Pixel IDs with custom names/labels.</p>
            </div>
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={handleAddPixel}
              className="flex items-center gap-1.5 shrink-0 self-start sm:self-auto"
            >
              <Plus className="size-4" />
              Add New Pixel
            </Button>
          </div>

          {metaPixelsList.length === 0 ? (
            <div className="rounded-xl border border-dashed border-border p-6 text-center">
              <p className="text-sm text-muted-foreground">No Meta Pixels added yet.</p>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={handleAddPixel}
                className="mt-2 text-primary hover:text-primary"
              >
                + Click to Add First Meta Pixel
              </Button>
            </div>
          ) : (
            <div className="space-y-4">
              {metaPixelsList.map((pixel, index) => (
                <div key={index} className="rounded-xl border border-border p-4 bg-muted/20 space-y-3 relative">
                  <div className="flex items-center justify-between border-b border-border pb-2">
                    <span className="text-xs font-semibold text-primary">Pixel #{index + 1} Configuration</span>
                    <button
                      type="button"
                      onClick={() => handleRemovePixel(index)}
                      className="flex h-8 w-8 items-center justify-center rounded-lg border border-border text-muted-foreground transition-colors hover:bg-destructive/10 hover:text-destructive"
                      title="Remove Pixel"
                    >
                      <Trash2 className="size-4" />
                    </button>
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div>
                      <label className="mb-1 block text-xs font-medium text-muted-foreground">Pixel Name / Label</label>
                      <Input
                        value={pixel.name || ""}
                        onChange={(e) => handlePixelChange(index, "name", e.target.value)}
                        autoComplete="off"
                        placeholder="e.g. Main Ad Account"
                      />
                    </div>
                    <div>
                      <label className="mb-1 block text-xs font-medium text-muted-foreground">Dataset ID / Pixel ID (Numbers Only)</label>
                      <Input
                        value={pixel.pixelId || ""}
                        onChange={(e) => handlePixelChange(index, "pixelId", e.target.value)}
                        autoComplete="off"
                        placeholder="e.g. 1767220244512872"
                      />
                    </div>
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                    <div className="sm:col-span-2">
                      <div className="mb-1 flex items-center justify-between gap-2">
                        <label className="block text-xs font-medium text-muted-foreground">
                          CAPI Access Token (Server-Side Tracking)
                        </label>
                        {pixel.hasAccessToken && (
                          <div className="flex items-center gap-2 text-[11px]">
                            <span className="font-mono text-emerald-600 dark:text-emerald-400">
                              Saved: {pixel.accessTokenMasked || "••••••••"}
                            </span>
                            <button
                              type="button"
                              onClick={() => handleClearPixelToken(index)}
                              className="text-destructive hover:underline"
                            >
                              Remove
                            </button>
                          </div>
                        )}
                      </div>
                      <Input
                        type="password"
                        autoComplete="new-password"
                        value={pixel.accessToken || ""}
                        onChange={(e) => handlePixelChange(index, "accessToken", e.target.value)}
                        placeholder={
                          pixel.hasAccessToken
                            ? "Saved (leave blank to keep, or paste new token)"
                            : "e.g. EAA19QSSR708..."
                        }
                      />
                    </div>
                    <div>
                      <div className="mb-1 flex items-center justify-between gap-2">
                        <label className="block text-xs font-medium text-muted-foreground">
                          Test Event Code (Optional)
                        </label>
                        {pixel.testEventCode && (
                          <button
                            type="button"
                            onClick={() => handleClearPixelTestCode(index)}
                            className="text-[11px] text-destructive hover:underline"
                          >
                            Clear
                          </button>
                        )}
                      </div>
                      <Input
                        value={pixel.testEventCode || ""}
                        onChange={(e) => handlePixelChange(index, "testEventCode", e.target.value)}
                        autoComplete="off"
                        placeholder="e.g. TEST81289"
                      />
                    </div>
                  </div>
                  {pixel.pixelId && (
                    <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                      <span className="text-[11px] text-muted-foreground">
                        Save settings before testing newly entered tokens.
                      </span>
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        disabled={testCapiMutation.isPending || !pixel.hasAccessToken}
                        onClick={() =>
                          testCapiMutation.mutate({
                            pixelId: pixel.pixelId,
                            testEventCode: pixel.testEventCode || "",
                          })
                        }
                      >
                        {testCapiMutation.isPending ? (
                          <>
                            <Loader2 className="mr-1.5 size-3.5 animate-spin" />
                            Testing CAPI...
                          </>
                        ) : (
                          "Test CAPI Event"
                        )}
                      </Button>
                    </div>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>

        {/* Google Tag Manager (GTM) Section */}
        <div className="border-t border-border pt-6 space-y-4">
          <div>
            <h3 className="text-base font-semibold text-foreground">
              Google Tag Manager (GTM)
            </h3>
            <p className="text-xs text-muted-foreground mt-0.5">
              Paste your Google Tag Manager Container ID. It will automatically load across the entire website.
            </p>
          </div>

          <div className="max-w-md">
            <label className="mb-1 block text-xs font-medium text-muted-foreground">
              GTM Container ID (No Token Needed)
            </label>
            <Input
              value={gtmId}
              onChange={(e) => setGtmId(e.target.value)}
              autoComplete="off"
              placeholder="e.g. GTM-XXXXXXX"
            />
            <p className="mt-1.5 text-[11px] text-muted-foreground">
              Format: <span className="font-mono text-primary font-semibold">GTM-XXXXXXX</span> (Find this at the top right of your GTM account)
            </p>
          </div>
        </div>

        <div className="border-t border-border pt-6 space-y-4">
          <h3 className="text-base font-semibold text-foreground">Social Media Links</h3>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div>
              <label className="mb-1 block text-xs font-medium text-muted-foreground">Facebook URL</label>
              <Input
                value={displayFacebookUrl}
                onChange={(e) => { setFbEdited(true); setFacebookUrl(e.target.value); }}
                placeholder="https://facebook.com/yourpage"
              />
            </div>

            <div>
              <label className="mb-1 block text-xs font-medium text-muted-foreground">Instagram URL</label>
              <Input
                value={displayInstagramUrl}
                onChange={(e) => { setInstaEdited(true); setInstagramUrl(e.target.value); }}
                placeholder="https://instagram.com/yourprofile"
              />
            </div>

            <div>
              <label className="mb-1 block text-xs font-medium text-muted-foreground">TikTok URL</label>
              <Input
                value={displayTiktokUrl}
                onChange={(e) => { setTiktokEdited(true); setTiktokUrl(e.target.value); }}
                placeholder="https://tiktok.com/@yourprofile"
              />
            </div>

            <div>
              <label className="mb-1 block text-xs font-medium text-muted-foreground">YouTube URL</label>
              <Input
                value={displayYoutubeUrl}
                onChange={(e) => { setYtEdited(true); setYoutubeUrl(e.target.value); }}
                placeholder="https://youtube.com/@yourchannel"
              />
            </div>
          </div>
        </div>

        <div className="pt-2">
          <Button type="submit" disabled={mutation.isPending}>
            {mutation.isPending ? (
              <>
                <Loader2 className="size-4 animate-spin" data-icon="inline-start" />
                Saving...
              </>
            ) : (
              "Save Settings"
            )}
          </Button>
        </div>
      </form>
    </div>
  );
}
