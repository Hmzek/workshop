import { type MutableRefObject, useEffect, useEffectEvent, useRef, useState } from "react";
import {
  api,
  formatUserErrorDetail,
  getSessionGeneration,
  type MeResponse,
  setSessionToken,
  subscribeSessionChange,
  type UserFacingError,
  type UserPolicyState,
  withErrorPrefix,
} from "../api";
import { useSessionRequestGuard } from "../hooks/useSessionRequestGuard";
import { type ExternalUrlOpenResult, openDeviceLoginUrl } from "../lib/install-bridge";
import {
  beginDeviceLogin,
  type DeviceLogin,
  finishDeviceLogin,
  forgetDeviceLogin,
  resumeDeviceLogin,
} from "./deviceLogin";

type Feedback = { setNotice: (message: string | null) => void };
type WorkshopSessionOptions = Feedback & {
  embedded: boolean;
  resetAuthView: () => void;
  openExternalUrl?: (url: string) => Promise<ExternalUrlOpenResult>;
};

const STORAGE_ERROR = "浏览器无法保存登录状态。请允许工坊使用网站存储后重新登录。";

function isGuildAdmissionError(message: string): boolean {
  return message.includes("不在允许的 Discord 服务器中") || message.includes("缺少允许的 Discord 身份组");
}

async function executeOAuthFlow({
  mode,
  controller,
  loginController,
  deviceLogin,
  resumed,
  openExternalUrl,
  setLoginFallback,
  setNotice,
  onSuccess,
  onFailure,
}: {
  mode: "browser" | "device";
  controller: AbortController;
  loginController: MutableRefObject<AbortController | null>;
  deviceLogin: MutableRefObject<DeviceLogin | null>;
  resumed?: DeviceLogin | null;
  openExternalUrl?: (url: string) => Promise<ExternalUrlOpenResult>;
  setLoginFallback: (url: string | null) => void;
  setNotice: Feedback["setNotice"];
  onSuccess: (token: string, notify: boolean) => Promise<void>;
  onFailure: (error: UserFacingError, hasExplicitInvite?: boolean) => void;
}): Promise<void> {
  if (mode === "browser") {
    const { flow } = await api.createAuthFlow("browser");
    if (controller.signal.aborted) return;
    const browserListener = new AbortController();
    const abortBrowserListener = (): void => browserListener.abort();
    controller.signal.addEventListener("abort", abortBrowserListener, { once: true });
    const onMessage = (event: MessageEvent): void => {
      if (event.origin !== location.origin || browserListener.signal.aborted || controller.signal.aborted) return;
      const data: { type?: unknown; state?: unknown; token?: unknown; error?: unknown; inviteUrl?: unknown } =
        event.data ?? {};
      if (data.state !== flow.state) return;
      if (data.type === "oauth-error" && typeof data.error === "string") {
        controller.abort();
        if (loginController.current === controller) loginController.current = null;
        onFailure(formatUserErrorDetail(data.error), typeof data.inviteUrl === "string" && data.inviteUrl.length > 0);
        return;
      }
      if (data.type !== "oauth-success" || typeof data.token !== "string") return;
      browserListener.abort();
      void onSuccess(data.token, false).finally(() => {
        if (loginController.current === controller) loginController.current = null;
      });
    };
    window.addEventListener("message", onMessage, { signal: browserListener.signal });
    const popup = window.open(flow.url, "cw-discord-login", "width=520,height=720");
    if (popup) return;
    browserListener.abort();
    controller.signal.removeEventListener("abort", abortBrowserListener);
  }

  let login = resumed;
  if (!login) {
    const { flow, binding } = await api.createAuthFlow("device");
    if (controller.signal.aborted || api.hasSession()) return;
    if (!flow.deviceCode) throw new Error("未收到登录凭据，请重新登录。");
    login = beginDeviceLogin(
      { id: flow.id, deviceCode: flow.deviceCode, binding, expiresAt: Date.parse(flow.expiresAt) },
      mode === "device",
    );
    deviceLogin.current = login;
    if (login.flow.id === flow.id) {
      setLoginFallback(flow.url);
      const warn = mode === "device" && !login.saved ? " 当前无法保留登录进度，请勿关闭工坊。" : "";
      setNotice("请前往 Discord 授权，然后返回此页。" + warn);
      // The host opener can suspend on mobile. Start waiting for the receipt independently.
      if (mode === "device") void openDeviceLoginUrl(flow.url, openExternalUrl).catch(() => false);
    } else setLoginFallback("");
  } else {
    deviceLogin.current = login;
    setLoginFallback("");
    setNotice("正在接续上一次 Discord 登录。");
  }
  try {
    await finishDeviceLogin(login, controller, (token) => onSuccess(token, true));
  } catch (reason) {
    if (loginController.current === controller) onFailure(formatUserErrorDetail(reason));
  } finally {
    if (loginController.current === controller) {
      forgetDeviceLogin(login);
      deviceLogin.current = null;
      loginController.current = null;
      setLoginFallback(null);
    }
  }
}

export function useWorkshopSession({ embedded, setNotice, resetAuthView, openExternalUrl }: WorkshopSessionOptions) {
  const [verified, setAccount] = useState<(MeResponse & { generation: number; matches: () => boolean }) | null>(null);
  const account = verified?.generation === getSessionGeneration() ? verified : null;
  const [policyDialogOpen, setPolicyDialogOpen] = useState(false);
  const [authInviteHint, setAuthInviteHint] = useState(false);
  const [loginFallback, setLoginFallback] = useState<string | null>(null);
  const [sessionError, setSessionError] = useState<UserFacingError | null>(null);
  const [loginError, setLoginError] = useState<UserFacingError | null>(null);
  const loginController = useRef<AbortController | null>(null);
  const logoutController = useRef<AbortController | null>(null);
  const deviceLogin = useRef<DeviceLogin | null>(null);
  const promptedGeneration = useRef<number>(-1);
  const internalSessionChange = useRef(false);
  const accountRequest = useSessionRequestGuard();

  useEffect(
    () => () => {
      const active = loginController.current;
      loginController.current = null;
      active?.abort(); // detach this observer; a new iframe may resume the receipt
      logoutController.current?.abort();
    },
    [],
  );

  const identity =
    account && (account.policy.accepted || account.user.banned)
      ? { user: account.user, current: account.matches }
      : null;
  const canAuthor = Boolean(account?.policy.accepted && account.canAuthor && !account.user.banned);
  const pendingPolicyUser = account && !account.user.banned && !account.policy.accepted ? account.user : null;
  const policyState: UserPolicyState | null = account?.policy ?? null;

  // Only a missing or conclusively expired startup session may resume a pending device login.
  async function refreshMe(attempt?: { signal: AbortSignal; notify: boolean; token: string }): Promise<boolean> {
    const request = accountRequest.begin();
    const check = api.checkSession(attempt?.token, attempt?.signal);
    if (!check) {
      if (attempt) setLoginError({ message: STORAGE_ERROR, detail: null });
      setAccount(null);
      return !attempt;
    }
    const { generation, matches } = check;
    function stillCurrent(): boolean {
      if (!request.isCurrent() || attempt?.signal.aborted) return false;
      if (matches()) return true;
      setAccount(null);
      setSessionError({ message: "登录状态已变化，请重新确认。", detail: null });
      return false;
    }
    setSessionError(null);
    try {
      const value = await check.response;
      if (!stillCurrent()) return false;
      setLoginError(null);
      setAccount({ ...value, generation, matches: account?.matches() ? account.matches : matches });
      if (!value.user.banned && !value.policy.accepted && (attempt || promptedGeneration.current !== generation)) {
        promptedGeneration.current = generation;
        setPolicyDialogOpen(true);
      } else if (attempt?.notify && !value.user.banned && value.policy.accepted) {
        setNotice("登录成功。");
      }
    } catch (reason) {
      if (!stillCurrent()) return false;
      const result = check.revokeIfConfirmed(reason);
      if (!result) {
        setSessionError(withErrorPrefix("无法恢复登录状态：", reason));
      } else if (result !== "superseded") {
        setAccount(null);
        if (result === "storage-unverified") setSessionError({ message: STORAGE_ERROR, detail: null });
        else if (attempt) setLoginError(formatUserErrorDetail(reason));
        return result === "cleared";
      }
    }
    return false;
  }

  const onSessionChange = useEffectEvent((external: boolean) => {
    if (internalSessionChange.current) return;
    if (external) logoutController.current?.abort();
    forgetDeviceLogin(deviceLogin.current ?? (external && embedded ? resumeDeviceLogin() : null));
    deviceLogin.current = null;
    const activeLogin = loginController.current;
    if (activeLogin) {
      loginController.current = null;
      activeLogin.abort();
    }
    setLoginError(null);
    setLoginFallback(null);
    setAuthInviteHint(false);
    setAccount(null);
    setPolicyDialogOpen(false);
    setSessionError(null);
    if (api.hasSession()) {
      void refreshMe();
    } else {
      resetAuthView();
    }
  });

  function startLogin(resumed?: DeviceLogin | null): void {
    if (pendingPolicyUser) {
      setPolicyDialogOpen(true);
      return;
    }
    if (api.hasSession()) {
      void refreshMe();
      return;
    }
    if (loginController.current && !loginController.current.signal.aborted) {
      if (embedded || deviceLogin.current) return;
      loginController.current.abort(); // a closed standalone popup can be reopened
    }
    const controller = new AbortController();
    loginController.current = controller;
    setLoginError(null);
    setNotice(null);
    setSessionError(null);
    setAuthInviteHint(false);
    setLoginFallback(null);
    void executeOAuthFlow({
      mode: embedded ? "device" : "browser",
      controller,
      loginController,
      deviceLogin,
      resumed,
      openExternalUrl,
      setLoginFallback,
      setNotice,
      onSuccess: async (token, notify) => {
        if (controller.signal.aborted || api.hasSession()) return;
        setNotice(null);
        setLoginFallback(null);
        setAuthInviteHint(false);
        internalSessionChange.current = true;
        let stored = false;
        try {
          stored = Boolean(token) && setSessionToken(token);
        } finally {
          internalSessionChange.current = false;
        }
        if (!stored) {
          setLoginError({ message: STORAGE_ERROR, detail: null });
          return;
        }
        await refreshMe({ signal: controller.signal, notify, token });
      },
      onFailure: (error, hasExplicitInvite = false) => {
        setLoginFallback(null);
        setNotice(null);
        setLoginError(error);
        setAuthInviteHint(hasExplicitInvite || isGuildAdmissionError(error.message));
      },
    }).catch((reason) => {
      if (loginController.current !== controller) return;
      loginController.current = null;
      setLoginError(formatUserErrorDetail(reason));
    });
  }

  const boot = useEffectEvent(async (signal: AbortSignal) => {
    const mayResume = await refreshMe();
    if (signal.aborted || !embedded) return;
    if (api.hasSession()) {
      forgetDeviceLogin(resumeDeviceLogin());
      return;
    }
    if (!mayResume) return;
    const pending = resumeDeviceLogin((message) => setLoginError({ message, detail: null }));
    if (pending) startLogin(pending);
  });

  useEffect(() => {
    const controller = new AbortController();
    const unsubscribe = subscribeSessionChange((source) => {
      // A different document's session decision supersedes startup recovery. A local
      // 401, on the other hand, can still fall back to this tab's pending device flow.
      if (source === "storage") controller.abort();
      onSessionChange(source === "storage");
    });
    void boot(controller.signal);
    return () => {
      controller.abort();
      unsubscribe();
    };
  }, []);

  function cancelLogin(): void {
    const active = loginController.current;
    loginController.current = null;
    active?.abort();
    forgetDeviceLogin(deviceLogin.current);
    deviceLogin.current = null;
    setLoginFallback(null);
    setLoginError(null);
    setNotice(null);
  }

  function completePolicy(nextPolicy: UserPolicyState): void {
    setAccount((current) => (current ? { ...current, policy: nextPolicy } : current));
    setPolicyDialogOpen(false);
    setNotice("已完成工坊使用政策确认，现在可以正常使用全部功能。");
  }

  async function logout(): Promise<boolean> {
    cancelLogin();
    setAuthInviteHint(false);
    setPolicyDialogOpen(false);
    const generation = getSessionGeneration();
    setLoginError(null);
    const controller = new AbortController();
    logoutController.current = controller;
    const timeout = window.setTimeout(() => controller.abort(), 8_000);
    try {
      const result = await api.logout(controller.signal);
      if (result === "superseded") return false;
      if (controller.signal.aborted || (generation !== getSessionGeneration() && api.hasSession())) return false;
      setAccount(null);
      setSessionError(null);
      if (result === "storage-unverified") {
        setNotice("原会话已注销，无法确认本机登录信息是否已清除。请检查浏览器的网站存储权限。");
      }
      return true;
    } catch (reason) {
      if (generation === getSessionGeneration()) {
        setLoginError(
          controller.signal.aborted
            ? { message: "退出登录超时，暂时无法确认是否已退出。请先复制未保存的内容。", detail: null }
            : withErrorPrefix("退出登录失败：", reason),
        );
      }
      return false;
    } finally {
      window.clearTimeout(timeout);
      logoutController.current = null;
    }
  }

  return {
    identity,
    me: identity?.user ?? null,
    canAuthor,
    unreadNotificationsCount: account?.unreadNotificationsCount ?? 0,
    unreadNotificationsByKind: account?.unreadNotificationsByKind,
    pendingPolicyUser,
    policyState,
    policyDialogOpen,
    setPolicyDialogOpen,
    completePolicy,
    authInviteHint,
    loginError,
    dismissLoginError: () => {
      setLoginError(null);
      setAuthInviteHint(false);
    },
    logout,
    login: () => startLogin(embedded ? resumeDeviceLogin() : null),
    cancelLogin,
    loginFallback,
    refreshMe,
    sessionError,
  };
}
