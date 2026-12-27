import type { SharedPayload } from './share-intake';

async function message(type: string, id: string): Promise<{ payload?: SharedPayload | null; ok?: boolean }> {
  const registration = await Promise.race([
    navigator.serviceWorker.ready,
    new Promise<never>((_, reject) => setTimeout(() => reject(new Error('Прием не готов. Повторите отправку или вставьте SMS.')), 8000)),
  ]);
  const worker = navigator.serviceWorker.controller ?? registration.active;
  if (!worker) throw new Error('Локальный прием недоступен. Вставьте текст SMS.');
  return new Promise((resolve, reject) => {
    const channel = new MessageChannel();
    const timer = setTimeout(() => { channel.port1.close(); reject(new Error('Время приема истекло. Повторите «Поделиться» или вставьте SMS.')); }, 8000);
    channel.port1.onmessage = event => { clearTimeout(timer); channel.port1.close(); resolve(event.data); };
    worker.postMessage({ type, id }, [channel.port2]);
  });
}

export async function receiveSharedInput(id: string): Promise<SharedPayload> {
  if (!('serviceWorker' in navigator) || !/^[a-f\d-]{36}$/i.test(id)) throw new Error('Прием недоступен. Повторите отправку или вставьте SMS.');
  const result = await message('TAKE_SHARE', id);
  if (!result.payload) throw new Error('Данные приема уже обработаны или истекли. Повторите отправку или вставьте SMS.');
  return result.payload;
}
export async function acknowledgeShare(id: string) { await message('ACK_SHARE', id); }
