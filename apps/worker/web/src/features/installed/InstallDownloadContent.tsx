import { CircleAlert, LoaderCircle } from "lucide-react";
import { Button } from "../../components/ui/button";
import { DiagnosticDetails } from "../../components/ui/diagnostic-details";
import { DialogBody, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "../../components/ui/dialog";
import type { InstallDownload } from "./useHostMutations";

export function InstallDownloadContent({
  download: { project, action, progress, error, recovery },
  installBlock,
  onClose,
  onRetry,
  onRefresh,
}: {
  download: InstallDownload;
  installBlock: string | null;
  onClose: () => void;
  onRetry: () => void;
  onRefresh: () => void;
}) {
  const label = action === "update" ? "更新" : "安装";
  return (
    <>
      <DialogHeader className="shrink-0 pr-12">
        <DialogTitle>{error ? "下载失败" : `准备${label}`}</DialogTitle>
        <DialogDescription className="mt-1 line-clamp-2 [overflow-wrap:anywhere]">{project.title}</DialogDescription>
      </DialogHeader>
      <DialogBody className="px-5 py-4 text-sm [overflow-wrap:anywhere]">
        {error ? (
          <>
            <div role="alert" className="flex items-start gap-2 font-medium text-danger">
              <CircleAlert aria-hidden="true" className="mt-0.5 size-4 shrink-0" />
              {error.message}
            </div>
            <DiagnosticDetails detail={error.detail} tone="danger" />
          </>
        ) : (
          <div role="status" className="flex items-center gap-2 font-medium text-warning">
            <LoaderCircle aria-hidden="true" className="size-4 shrink-0 motion-safe:animate-spin" />
            {progress}
          </div>
        )}
        <p className="mt-2 mb-0 text-compact text-muted">
          {error ? installBlock || "尚未写入酒馆，本地内容未改动。" : "下载并校验完成后，可核对本次改动。"}
        </p>
      </DialogBody>
      <DialogFooter>
        <Button type="button" variant="ghost" onClick={onClose}>
          {error ? "关闭" : "取消下载"}
        </Button>
        {error && !installBlock && recovery !== "close" ? (
          <Button type="button" variant="default" onClick={recovery === "refresh" ? onRefresh : onRetry}>
            {recovery === "refresh" ? "刷新作品信息" : "重新下载"}
          </Button>
        ) : null}
      </DialogFooter>
    </>
  );
}
