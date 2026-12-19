/** 近景工位的可重复材质。污迹和涂层色差用固定种子生成，随几何体旋转。 */
import { canvasTex, rand } from './util';
import { finish } from './hardware';

function speckle(c: CanvasRenderingContext2D, amount: number, amplitude: number) {
  const { width: w, height: h } = c.canvas;
  const image = c.getImageData(0, 0, w, h);
  const random = rand(4218);
  for (let k = 0; k < image.data.length; k += 4) {
    const x = (random() - 0.5) * amplitude * (random() < amount ? 2.42 : 1);
    for (let j = 0; j < 3; j++) image.data[k + j] += x;
  }
  c.putImageData(image, 0, 0);
}

export function pouredConcrete() {
  const map = canvasTex(1024, 384, (c, w, h) => {
    const random = rand(350);
    for (let j = 0; j < 3; j++)
      for (let i = 0; i < 8; i++) {
        const x = i * 128,
          y = j * 128;
        const g = 151 + Math.floor(random() * 17);
        c.fillStyle = 'rgb(' + [g, g, g - 4] + ')';
        c.fillRect(x, y, 128, 128);
        c.strokeStyle = 'rgba(27,31,33,.47)';
        c.strokeRect(x + 0.5, y + 0.5, 127, 127);
        c.fillStyle = 'rgba(34,29,24,.72)';
        for (const u of [13, 114]) for (const v of [18, 109]) c.fillRect(x + u, y + v, 2.3, 2.3);
      }
    for (let k = 0; k < 530; k++) {
      const x = random() * w,
        y = Math.floor(random() * 3) * 128;
      const falloff = c.createLinearGradient(x, y, x, y + 72 + random() * 118);
      falloff.addColorStop(0, 'rgba(51,42,32,.091)');
      falloff.addColorStop(1, 'rgba(49,46,29,0)');
      c.fillStyle = falloff;
      c.fillRect(x, y, 1 + random() * 14, 145);
    }
    const occlusion = c.createLinearGradient(0, 0, 0, h);
    occlusion.addColorStop(0, 'rgba(18,19,22,.54)');
    occlusion.addColorStop(0.16, 'rgba(18,19,22,.03)');
    occlusion.addColorStop(0.77, 'rgba(63,54,49,.02)');
    occlusion.addColorStop(1, 'rgba(28,24,16,.47)');
    c.fillStyle = occlusion;
    c.fillRect(0, 0, w, h);
    speckle(c, 0.09, 23);
  });
  return finish(0xffffff, 0.94, 0.01, { map, bumpMap: map, bumpScale: 0.034 });
}

export function launchDeck() {
  const map = canvasTex(1024, 256, (c, w, h) => {
    const random = rand(981);
    c.fillStyle = '#343e47';
    c.fillRect(0, 0, w, h);
    for (let j = 0; j < 2; j++)
      for (let i = 0; i < 8; i++) {
        const x = i * 128,
          y = j * 128;
        c.fillStyle = 'rgba(148,157,167,' + (0.03 + random() * 0.117) + ')';
        c.fillRect(x + 1, y + 1, 126, 126);
        c.strokeStyle = 'rgba(27,29,31,.87)';
        c.strokeRect(x + 0.5, y + 0.5, 127, 127);
        for (const r of [8, 119])
          for (let u = 10; u < 122; u += 27) {
            c.fillStyle = '#191e25';
            c.fillRect(x + r, y + u, 3.4, 3.4);
            c.fillStyle = '#9bacb5';
            c.fillRect(x + r - 0.25, y + u - 0.25, 2.5, 1.84);
          }
      }
    const char = c.createLinearGradient(0, 0, 0, h);
    char.addColorStop(0, 'rgba(16,12,9,.79)');
    char.addColorStop(0.32, 'rgba(33,31,25,.024)');
    char.addColorStop(0.87, 'rgba(17,13,11,.15)');
    char.addColorStop(1, 'rgba(25,19,15,.53)');
    c.fillStyle = char;
    c.fillRect(0, 0, w, h);
    speckle(c, 0.054, 17);
  });
  return finish(0xffffff, 0.58, 0.45, { map, bumpMap: map, bumpScale: 0.019 });
}

export function siding() {
  const map = canvasTex(1024, 512, (c, w, h) => {
    const random = rand(271);
    c.fillStyle = '#bcc4c9';
    c.fillRect(0, 0, w, h);
    for (let x = 0; x < w; x += 6) {
      c.fillStyle = 'rgba(36,56,77,' + (0.13 + random() * 0.23) + ')';
      c.fillRect(x, 0, 2, h);
      c.fillStyle = 'rgba(255,255,255,.33)';
      c.fillRect(x + 2, 0, 1.45, h);
    }
    for (let j = 0; j < 8; j++) {
      c.fillStyle = 'rgba(27,43,58,.35)';
      c.fillRect(0, j * 64, w, 2);
      c.fillStyle = 'rgba(255,255,255,.33)';
      c.fillRect(0, j * 64 + 2, w, 1);
    }
    const weather = c.createLinearGradient(0, 0, 0, h);
    weather.addColorStop(0, 'rgba(41,48,56,.34)');
    weather.addColorStop(0.19, 'rgba(23,41,41,.03)');
    weather.addColorStop(0.87, 'rgba(20,27,31,.08)');
    weather.addColorStop(1, 'rgba(47,52,36,.34)');
    c.fillStyle = weather;
    c.fillRect(0, 0, w, h);
  });
  return finish(0xffffff, 0.67, 0.16, { map });
}

export function buildingSign() {
  const map = canvasTex(768, 256, (c, w, h) => {
    c.fillStyle = '#132a44';
    c.fillRect(0, 0, w, h);
    c.fillStyle = '#d94230';
    c.fillRect(0, 0, w, 19);
    c.textAlign = 'center';
    c.textBaseline = 'middle';
    c.fillStyle = '#f6f9ff';
    c.font = 'bold 132px Bahnschrift,Arial';
    c.fillText('VAB 01', w * 0.5, h * 0.57);
  });
  return finish(0xffffff, 0.72, 0.09, { map });
}
