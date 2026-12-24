export type TypeKey = 'taeyang' | 'soyang' | 'taeeum' | 'soeum'

export const TYPE_KEYS: TypeKey[] = ['taeyang', 'soyang', 'taeeum', 'soeum']

export interface Constitution {
  key: TypeKey
  name: string
  hanja: string
  color: string
  organ: string // 장부 대소
  organHanja: string
  healthSign: string // 이론에서 편안한 때로 보는 신호
}

export const CONSTITUTIONS: Record<TypeKey, Constitution> = {
  taeyang: {
    key: 'taeyang',
    name: '태양인',
    hanja: '太陽人',
    color: '#D9A93F',
    organ: '폐대간소',
    organHanja: '肺大肝小',
    healthSign: '소변이 시원하고 양이 충분하면 편안한 때로 봅니다',
  },
  soyang: {
    key: 'soyang',
    name: '소양인',
    hanja: '少陽人',
    color: '#C8643A',
    organ: '비대신소',
    organHanja: '脾大腎小',
    healthSign: '대변이 막힘없이 잘 통하면 편안한 때로 봅니다',
  },
  taeeum: {
    key: 'taeeum',
    name: '태음인',
    hanja: '太陰人',
    color: '#4F9470',
    organ: '간대폐소',
    organHanja: '肝大肺小',
    healthSign: '땀이 잘 나고 땀 흘린 뒤 개운하면 편안한 때로 봅니다',
  },
  soeum: {
    key: 'soeum',
    name: '소음인',
    hanja: '少陰人',
    color: '#5C7CC4',
    organ: '신대비소',
    organHanja: '腎大脾小',
    healthSign: '소화가 잘 되고 식욕이 좋으면 편안한 때로 봅니다',
  },
}

// 사상의학 4장부 (폐·비·간·신)
export const ORGANS = [
  { key: 'lung', name: '폐', hanja: '肺' },
  { key: 'spleen', name: '비', hanja: '脾' },
  { key: 'liver', name: '간', hanja: '肝' },
  { key: 'kidney', name: '신', hanja: '腎' },
] as const

export type OrganKey = (typeof ORGANS)[number]['key']

// 체질별 장부 대소 효과: +큼, -작음
export const ORGAN_EFFECT: Record<TypeKey, Record<OrganKey, number>> = {
  taeyang: { lung: 1, spleen: 0, liver: -1, kidney: 0 },
  soyang: { lung: 0, spleen: 1, liver: 0, kidney: -1 },
  taeeum: { lung: -1, spleen: 0, liver: 1, kidney: 0 },
  soeum: { lung: 0, spleen: -1, liver: 0, kidney: 1 },
}
