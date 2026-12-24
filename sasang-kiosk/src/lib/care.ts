import type { TypeKey } from '../data/constitutions'
import type { Profile } from './scoring'

export interface Care { eat: string; less: string; move: string; mind: string }
/** 이론에서 권하는 것(효과가 확인된 것은 아니다). 한 칸에 셋까지만 적는다 */
export const CARE: Record<TypeKey, Care> = {
  taeeum: { eat: '소고기, 콩과 두부, 무와 도라지', less: '늦은 밤 음식, 단 음료, 과식', move: '땀이 살짝 밸 만큼 걷기. 더운 날과 사우나에서는 무리하지 않기', mind: '낯선 일을 하나 골라 작게 시작하기' },
  soyang: { eat: '돼지고기, 보리, 오이와 배추', less: '매운 음식, 술, 자극이 센 양념', move: '하체를 쓰는 운동. 빠르게 몰아치기보다 같은 시각에 꾸준히', mind: '시작한 일 하나를 끝낸 뒤 다음으로 넘어가기' },
  soeum: { eat: '닭고기, 찹쌀, 생강과 대추', less: '얼음 음료, 찬 음식, 한꺼번에 많이 먹기', move: '숨이 차지 않을 만큼 걷기와 스트레칭. 끝나면 땀을 말리고 옷을 덧입기', mind: '걱정은 종이에 적어 두고, 하나만 오늘 처리하기' },
  taeyang: { eat: '메밀, 조개, 푸른 잎채소', less: '기름진 고기, 맵고 센 양념, 술', move: '다리를 쓰는 운동을 가볍게. 오래 서 있은 날은 쉬기', mind: '정하기 전에 다른 사람의 말을 끝까지 듣기' },
}
/** 답과 어긋나는 제안을 그대로 두지 않는다 */
export function fit(t: TypeKey, given: Record<string, number>, p: Profile, engine: 'evidence' | 'classic' = 'evidence'): string[] {
  const a = engine === 'evidence' ? given : {} as Record<string, number> // 4체질 문항은 번호의 뜻이 달라 답을 끌어 쓰지 않는다
  const cold = a.temp === 1 || a.hands === 2, hot = a.temp === 0 || a.hands === 0
  const out: string[] = []
  if (a.digest === 2) out.push('자주 체하고 더부룩하다고 하셨습니다. 오래 이어졌다면 음식을 가리기보다 진료를 먼저 받아 보세요.')
  if (a.sweat === 2 && t !== 'soeum') out.push('땀을 흘리면 기운이 빠진다고 하셨습니다. 땀을 빼는 운동보다 가벼운 걷기부터 하세요.')
  if (t === 'soyang' && cold) out.push('이론에서는 소양인에게 서늘한 음식을 권하지만, 추위를 타거나 손발이 차다고 하셨습니다. 차지 않게 드시고, 몸이 불편하면 따르지 마세요.')
  if (t === 'soeum' && hot && !cold) out.push('이론에서는 소음인에게 따뜻한 음식을 권하지만, 더위를 타거나 손발이 따뜻하다고 하셨습니다. 생강이나 계피는 조금만 드세요.')
  if (t === 'taeeum' && a.appetite === 2) out.push('조금만 먹어도 배가 부르다고 하셨습니다. 양을 줄이라는 말은 맞지 않으니, 거르지 않는 쪽을 먼저 챙기세요.')
  if (p.age >= 70) out.push('운동은 하루 두세 번으로 나누고, 어지러우면 바로 멈추세요.')
  return out
}
