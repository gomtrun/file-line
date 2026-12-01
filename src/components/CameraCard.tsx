import { useTranslation } from "react-i18next";
import Clothespin from "./Clothespin";
import { useEntrySwing } from "./EntryCard";
import {
  cameraCardWidth,
  cameraImgHeight,
  cameraCellHeight,
  ropeY,
  PIN_ABOVE,
  SizeKey,
} from "../layout";

interface Props {
  width: number;
  size: SizeKey;
  x: number;
  tilt: number;
  zIndex: number;
  /** 点击相机：开始区域截图 */
  onShot: (e: React.MouseEvent) => void;
}

// 相机卡片（截图入口）：与入口卡片同款视觉（木夹子 + 木框 + 白格），
// 卡面只有一张相机图。常驻绳尾（入口卡片左侧），只响应点击：
// 不支持右键、不能拖动 / 重排 / 取下。
export default function CameraCard({ width, size, x, tilt, zIndex, onShot }: Props) {
  const { t } = useTranslation();
  const rotRef = useEntrySwing(tilt);
  const cw = cameraCardWidth(size);
  const pinY = ropeY(x, width) - PIN_ABOVE;

  return (
    <div
      className="pegged-slot entry-slot camera-slot"
      data-x={x}
      style={{
        left: x - cw / 2,
        top: pinY,
        ["--card-w" as string]: `${cw}px`,
        ["--entry-img-h" as string]: `${cameraImgHeight(size)}px`,
        ["--camera-cell-h" as string]: `${cameraCellHeight(size)}px`,
        zIndex,
      }}
    >
      <div className="pegged-dock">
        <div className="pegged-rot" ref={rotRef}>
          <Clothespin />
          <div
            className="card entry-card camera-card"
            onContextMenu={(e) => e.preventDefault()}
          >
            <div className="entry-imgs">
              <div className="entry-img-btn" title={t("entry.camera")} onClick={onShot}>
                <img src="/camera.png" alt={t("entry.camera")} draggable={false} />
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
