// Nút định vị (thay GeolocateControl của MapLibre): luôn bấm được, báo rõ lý do khi không lấy được vị trí.
// GeolocateControl mặc định tự khoá nút (biểu tượng gạch chéo) khi trình duyệt từng từ chối quyền vị trí –
// trên iPhone người dùng không biết phải làm gì. Ở đây mỗi lần bấm đều hỏi lại vị trí, lỗi thì hiện hướng dẫn.
import maplibregl, { type IControl, type Map as MlMap } from 'maplibre-gl';

const isIOS = () => /iPhone|iPad|iPod/i.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
const inApp = () => /Zalo|FBAN|FBAV|Instagram|Line\/|TikTok|musical_ly/i.test(navigator.userAgent);

export function locateErrorText(code: number | 'unsupported' | 'insecure'): string {
  if (code === 'unsupported') return 'Trình duyệt này không hỗ trợ định vị.';
  if (code === 'insecure') return 'Định vị chỉ dùng được trên trang https.';
  if (code === 1) {
    if (inApp()) return 'Ứng dụng đang mở trang này chặn định vị. Bấm ⋯ → “Mở bằng trình duyệt” (Safari / Chrome) rồi bấm lại nút định vị.';
    return isIOS()
      ? 'Bạn chưa cho phép vị trí. Vào Cài đặt › Quyền riêng tư & Bảo mật › Dịch vụ định vị: bật lên, chọn Safari (hoặc Chrome) › “Khi dùng ứng dụng”. Sau đó bấm aA trên thanh địa chỉ › Cài đặt trang web › Vị trí › Cho phép, rồi tải lại trang.'
      : 'Bạn chưa cho phép vị trí. Bấm biểu tượng ổ khoá cạnh địa chỉ trang › Quyền › Vị trí › Cho phép, rồi bấm lại nút định vị.';
  }
  if (code === 3) return 'Lấy vị trí quá lâu. Hãy bật GPS / Dịch vụ định vị, ra chỗ thoáng rồi bấm lại.';
  return 'Không lấy được vị trí. Hãy bật GPS / Dịch vụ định vị rồi bấm lại.';
}

export class LocateControl implements IControl {
  private map?: MlMap;
  private box?: HTMLDivElement;
  private btn?: HTMLButtonElement;
  private tip?: HTMLDivElement;
  private marker?: maplibregl.Marker;
  private timer = 0;

  onAdd(map: MlMap) {
    this.map = map;
    const box = document.createElement('div');
    box.className = 'maplibregl-ctrl maplibregl-ctrl-group locate-ctrl';
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'maplibregl-ctrl-geolocate';
    btn.title = 'Vị trí của tôi';
    btn.setAttribute('aria-label', 'Vị trí của tôi');
    btn.innerHTML = '<span class="maplibregl-ctrl-icon" aria-hidden="true"></span>';
    btn.onclick = () => this.locate();
    box.appendChild(btn);
    this.box = box;
    this.btn = btn;
    return box;
  }

  onRemove() {
    clearTimeout(this.timer);
    this.marker?.remove();
    this.tip?.remove();
    this.box?.remove();
    this.map = undefined;
  }

  private say(text: string | null) {
    clearTimeout(this.timer);
    this.tip?.remove();
    this.tip = undefined;
    if (!text || !this.map) return;
    const tip = document.createElement('div');
    tip.className = 'locate-tip';
    tip.setAttribute('role', 'alert');
    tip.textContent = text;
    const x = document.createElement('button');
    x.type = 'button';
    x.textContent = '✕';
    x.setAttribute('aria-label', 'Đóng');
    x.onclick = () => this.say(null);
    tip.appendChild(x);
    this.map.getContainer().appendChild(tip);
    this.tip = tip;
    this.timer = window.setTimeout(() => this.say(null), 15000);
  }

  private busy(on: boolean) {
    this.btn?.classList.toggle('maplibregl-ctrl-geolocate-waiting', on);
  }

  locate() {
    const map = this.map;
    if (!map) return;
    if (!window.isSecureContext) return this.say(locateErrorText('insecure'));
    if (!navigator.geolocation) return this.say(locateErrorText('unsupported'));
    this.say(null);
    this.busy(true);
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        this.busy(false);
        const lngLat: [number, number] = [pos.coords.longitude, pos.coords.latitude];
        if (!this.marker) {
          const dot = document.createElement('div');
          dot.className = 'maplibregl-user-location-dot locate-dot';
          dot.title = 'Vị trí của bạn';
          this.marker = new maplibregl.Marker({ element: dot });
        }
        this.marker.setLngLat(lngLat).addTo(map);
        this.btn?.classList.add('maplibregl-ctrl-geolocate-active');
        map.flyTo({ center: lngLat, zoom: Math.max(map.getZoom(), 15), duration: 1200 });
      },
      (err) => {
        this.busy(false);
        this.btn?.classList.remove('maplibregl-ctrl-geolocate-active');
        this.say(locateErrorText(err.code));
      },
      { enableHighAccuracy: true, timeout: 15000, maximumAge: 30000 },
    );
  }
}
