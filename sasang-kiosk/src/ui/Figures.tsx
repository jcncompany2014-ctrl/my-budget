/** 신상 화면의 풍속화 인물. 정수리 y = −750, 발끝 y = 0. 몸은 wide 만큼 넓어지고 얼굴은 조금만 따라간다 */
const Person = ({ wide, body, head }: { wide: number; body: React.ReactNode; head: React.ReactNode }) => (
  <g fill="none" strokeLinecap="round" strokeLinejoin="round">
    <g transform={`scale(${wide}, 1)`}>{body}</g>
    <g transform={`scale(${0.9 + (wide - 0.9) * 0.45}, 1)`}>{head}</g>
  </g>
)
export const FigureDefs = () => (
      <>
        <filter colorInterpolationFilters="sRGB" id="f-ink" x="-20%" y="-5%" width="140%" height="110%"><feTurbulence type="fractalNoise" baseFrequency=".03" numOctaves="3" seed="4" result="n"/><feDisplacementMap in="SourceGraphic" in2="n" scale="6"/></filter>
        <filter colorInterpolationFilters="sRGB" id="f-soak" x="-30%" y="-10%" width="160%" height="120%"><feTurbulence type="fractalNoise" baseFrequency=".034 .0035" numOctaves="3" seed="9" result="n"/><feDisplacementMap in="SourceGraphic" in2="n" scale="16" result="d"/><feGaussianBlur in="d" stdDeviation="3.2" result="b"/><feColorMatrix in="n" type="matrix" values="0 0 0 0 0  0 0 0 0 0  0 0 0 0 0  1.5 0 0 0 .18" result="m"/><feComposite in="b" in2="m" operator="in"/></filter>
        {/* 불 켜진 창호지 뒤에 선 사람: 밝은 옷은 옅게, 짙은 옷은 진하게 비친다 */}
        <filter colorInterpolationFilters="sRGB" id="f-shade" x="-25%" y="-4%" width="150%" height="108%"><feColorMatrix in="SourceGraphic" type="matrix" values=".75 -.75 0 0 .085  0 0 0 0 .055  0 0 0 0 .035  -.15 -.27 -.05 .95 0" result="s"/><feGaussianBlur in="s" stdDeviation="1.5" result="a"/><feGaussianBlur in="s" stdDeviation="11" result="b"/><feComponentTransfer in="b" result="c"><feFuncA type="linear" slope=".42"/></feComponentTransfer><feMerge><feMergeNode in="c"/><feMergeNode in="a"/></feMerge></filter>
        <linearGradient id="f-skirt" x1="0" y1="0" x2=".25" y2="1"><stop offset="0" stopColor="#15110e" stopOpacity=".95"/><stop offset=".45" stopColor="#1b1613" stopOpacity=".72"/><stop offset="1" stopColor="#231c17" stopOpacity=".40"/></linearGradient>
        <linearGradient id="f-robe" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stopColor="#1a1512" stopOpacity=".10"/><stop offset=".6" stopColor="#1a1512" stopOpacity=".26"/><stop offset="1" stopColor="#1a1512" stopOpacity=".48"/></linearGradient>
        <radialGradient id="f-skin" cx=".42" cy=".4" r=".7"><stop offset="0" stopColor="#f3e4c6" stopOpacity=".8"/><stop offset=".75" stopColor="#e6cfa6" stopOpacity=".8"/><stop offset="1" stopColor="#c7a878" stopOpacity=".8"/></radialGradient>
        <filter colorInterpolationFilters="sRGB" id="f-soft" x="-20%" y="-20%" width="140%" height="140%"><feTurbulence type="fractalNoise" baseFrequency=".09" numOctaves="2" seed="2" result="n"/><feDisplacementMap in="SourceGraphic" in2="n" scale="1.6"/></filter>
      </>
)
/** 갓과 도포 */
export const Man = ({ wide }: { wide: number }) => (
  <Person wide={wide}
    body={
      <>
        <g filter="url(#f-soak)"><path d="M-22 -640 C-58 -628 -76 -606 -82 -566 C-94 -500 -108 -420 -110 -360 C-84 -340 -60 -344 -46 -352 C-58 -240 -76 -120 -86 -34 C-34 -18 38 -18 88 -34 C78 -120 60 -240 50 -352 C62 -344 86 -340 112 -360 C110 -420 96 -500 84 -566 C78 -606 60 -628 22 -640Z" fill="url(#f-robe)"/></g>
        <g filter="url(#f-ink)">
        <path d="M-22 -640 C-58 -628 -76 -606 -82 -566 C-94 -500 -108 -420 -110 -360 C-84 -340 -60 -344 -46 -352 C-58 -240 -76 -120 -86 -34 C-34 -18 38 -18 88 -34 C78 -120 60 -240 50 -352 C62 -344 86 -340 112 -360 C110 -420 96 -500 84 -566 C78 -606 60 -628 22 -640 L0 -596Z" fill="#efe0bf" opacity=".7"/>
        <path d="M-22 -640 C-58 -628 -76 -606 -82 -566 C-94 -500 -108 -420 -110 -360 C-86 -338 -58 -342 -30 -362 M22 -640 C60 -628 78 -606 84 -566 C96 -500 110 -420 112 -360 C88 -338 60 -342 32 -362" stroke="#14100d" strokeWidth="3.8"/>
        <path d="M-48 -350 C-58 -240 -76 -120 -86 -34 C-34 -16 38 -16 88 -34 C78 -120 60 -240 51 -350" stroke="#14100d" strokeWidth="3.6"/>
        <path d="M-64 -560 C-62 -520 -44 -474 -14 -462 M66 -560 C64 -520 46 -474 16 -462 M-90 -470 C-70 -440 -40 -424 -14 -430 M92 -470 C72 -440 42 -424 16 -430 M-100 -400 C-80 -384 -56 -380 -30 -396 M102 -400 C82 -384 58 -380 32 -396" stroke="#14100d" strokeWidth="2.4" opacity=".6"/>
        <path d="M-30 -362 C-24 -396 -20 -430 -14 -462 C-6 -470 8 -470 16 -462 C22 -430 26 -396 32 -362 C14 -352 -12 -352 -30 -362Z" fill="#e9d7b2" fillOpacity=".82" stroke="#14100d" strokeWidth="2.8"/><path d="M-12 -458 C-8 -430 -8 -400 -12 -362 M4 -464 C6 -430 6 -400 4 -358 M14 -456 C16 -430 18 -400 18 -364" stroke="#14100d" strokeWidth="1.8" opacity=".5"/>
        <path d="M-20 -340 C-28 -230 -44 -120 -52 -30 M8 -340 C8 -230 6 -120 4 -28 M30 -340 C38 -230 52 -120 60 -32" stroke="#14100d" strokeWidth="2.2" opacity=".5"/>
        <path d="M-22 -640 C-16 -610 -4 -584 12 -556 M22 -640 C16 -616 8 -600 0 -588" stroke="#f8eed6" strokeWidth="8"/><path d="M-28 -638 C-21 -606 -8 -578 10 -550 M28 -638 C22 -612 14 -596 5 -582 M10 -550 C14 -530 16 -500 14 -472" stroke="#14100d" strokeWidth="2.6"/>
        <path d="M-58 -520 C-20 -508 24 -508 60 -520" stroke="#8e2417" strokeWidth="5"/><path d="M12 -512 C6 -470 -2 -430 0 -300 M18 -512 C20 -470 14 -430 18 -286" stroke="#8e2417" strokeWidth="4.2"/><path d="M0 -300 L-5 -262 M0 -300 L1 -258 M0 -300 L6 -262 M18 -286 L13 -248 M18 -286 L19 -244 M18 -286 L24 -248" stroke="#8e2417" strokeWidth="3"/>
        <path d="M-46 -26 C-58 -16 -62 -4 -48 -1 C-34 2 -18 0 -12 -6 L-12 -24Z M46 -26 C60 -16 64 -4 50 -1 C36 2 20 0 14 -6 L14 -24Z" fill="#120f0c"/>
        </g>
      </>
    }
    head={
      <>
        <g filter="url(#f-soft)">
        <path d="M-14 -668 C-14 -652 -18 -644 -23 -638 C-8 -622 10 -622 23 -638 C18 -644 14 -652 14 -668Z" fill="#dcc296" fillOpacity=".82"/><path d="M-15 -664 C-14 -652 -18 -644 -23 -638 M15 -664 C14 -652 18 -644 23 -638" stroke="#3a2b1d" strokeWidth="1.8"/>
        <path d="M-28 -716 C-28 -738 28 -738 28 -716 C28 -688 18 -664 0 -656 C-18 -664 -28 -688 -28 -716Z" fill="url(#f-skin)"/>
        <path d="M-28 -714 C-28 -688 -18 -664 0 -656 C18 -664 28 -688 28 -714" stroke="#3a2b1d" strokeWidth="1.9"/>
        <path d="M-21 -713 C-16 -718 -9 -717 -5 -713 M5 -713 C9 -717 16 -718 21 -713" stroke="#1c140d" strokeWidth="2.8"/>
        <path d="M-19 -703 C-15 -706 -10 -706 -6 -702 M6 -702 C10 -706 15 -706 19 -703" stroke="#120d09" strokeWidth="2.1"/><circle cx="-12.4" cy="-702" r="1.9" fill="#120d09"/><circle cx="12.4" cy="-702" r="1.9" fill="#120d09"/>
        <path d="M-2 -704 C-3 -694 -6 -688 -4 -685 C-1 -683 3 -683 5 -686" stroke="#5a4028" strokeWidth="1.5"/><path d="M-6 -674 C-2 -671.5 2 -671.5 6 -674" stroke="#7a3a26" strokeWidth="2.2"/>
        <path d="M-9 -679 C-6 -681 -2 -681 0 -680 C2 -681 6 -681 9 -679 M-9 -679 C-12 -676 -13 -672 -13 -668 M9 -679 C12 -676 13 -672 13 -668" stroke="#1c140d" strokeWidth="1.6" opacity=".8"/>
        <path d="M-6 -662 C-4 -650 -3 -640 -1 -628 M0 -661 C0 -648 0 -638 0 -624 M6 -662 C4 -650 3 -640 1 -628 M-3 -662 C-3 -648 -1 -638 0 -626" stroke="#1c140d" strokeWidth="1.5" opacity=".75"/>
        </g>
        <g filter="url(#f-ink)">
        <path d="M-29 -704 L-29 -736 L-23 -736 C-25 -726 -26 -714 -26 -704Z M29 -704 L29 -736 L23 -736 C25 -726 26 -714 26 -704Z" fill="#120f0c"/>
        <path d="M-30 -738 L-26 -798 C-14 -806 14 -806 26 -798 L30 -738Z" fill="#15110e" opacity=".88"/>
        <path d="M-88 -728 C-66 -746 66 -746 88 -728 C66 -716 40 -724 0 -724 C-40 -724 -66 -716 -88 -728Z" fill="#120f0c" opacity=".86"/><path d="M-88 -728 C-66 -746 66 -746 88 -728" stroke="#0d0b09" strokeWidth="2.4"/>
        <path d="M-26 -798 C-10 -792 10 -792 26 -798 M-29 -746 C-10 -740 10 -740 29 -746 M-14 -796 L-15 -744 M0 -794 L0 -742 M14 -796 L15 -744" stroke="#e8d6b0" strokeWidth="1.2" opacity=".3"/>
        <path d="M-27 -722 C-29 -690 -20 -650 -6 -622 M27 -722 C29 -690 20 -650 6 -622" stroke="#120f0c" strokeWidth="1.8" opacity=".8"/><circle cx="0" cy="-616" r="3.6" fill="#8e2417"/><path d="M-1 -612 L-4 -580 M2 -612 L3 -578" stroke="#120f0c" strokeWidth="1.8"/>
        </g>
      </>
    }
  />
)
/** 가체와 저고리, 치마 */
export const Woman = ({ wide }: { wide: number }) => (
  <Person wide={wide}
    body={
      <>
        <g filter="url(#f-soak)"><path d="M-50 -556 C-84 -470 -112 -330 -106 -190 C-103 -110 -92 -56 -84 -18 C-40 -4 44 -4 88 -18 C98 -60 108 -120 108 -196 C110 -330 82 -470 50 -556Z" fill="url(#f-skirt)"/></g>
        <g filter="url(#f-ink)">
        <path d="M-50 -556 C-86 -466 -114 -330 -107 -190 C-104 -110 -93 -56 -85 -19 M50 -556 C84 -468 112 -330 108 -196 C108 -120 99 -60 89 -19" stroke="#120f0c" strokeWidth="3.6"/>
        <path d="M-85 -19 C-60 -8 -44 -20 -24 -11 C-4 -4 12 -18 34 -10 C54 -4 72 -16 89 -19" stroke="#120f0c" strokeWidth="3"/>
        <path d="M-36 -540 C-60 -430 -80 -300 -78 -170 M-18 -536 C-34 -400 -46 -260 -44 -90 M4 -534 C2 -400 -6 -250 -4 -60 M22 -536 C36 -400 44 -260 40 -110 M38 -540 C60 -430 80 -300 80 -180" stroke="#0f0c0a" strokeWidth="2.2" opacity=".55"/>
        <path d="M-28 -500 C-46 -380 -60 -250 -60 -130 M12 -500 C16 -380 18 -240 18 -90 M54 -470 C68 -380 92 -280 94 -190" stroke="#f0dfbd" strokeWidth="2" opacity=".28"/>
        <path d="M-30 -8 C-24 -1 -10 0 -4 -6 M16 -7 C22 0 36 1 42 -6" stroke="#120f0c" strokeWidth="4"/>
        <path d="M-17 -634 C-44 -628 -64 -616 -70 -594 C-80 -560 -88 -528 -86 -506 C-84 -484 -50 -470 -14 -478 L-14 -498 C-34 -500 -52 -506 -56 -514 L-52 -546 C-20 -536 20 -536 52 -546 L56 -514 C50 -504 34 -500 16 -498 L16 -478 C52 -470 84 -484 86 -506 C88 -528 80 -560 70 -594 C64 -616 44 -628 17 -634 L0 -606Z" fill="#ecdab6"/>
        <path d="M-17 -634 C-44 -628 -64 -616 -70 -594 C-80 -560 -88 -528 -86 -506 C-84 -484 -50 -470 -14 -478 M17 -634 C44 -628 64 -616 70 -594 C80 -560 88 -528 86 -506 C84 -484 52 -470 16 -478 M-52 -546 C-20 -536 20 -536 52 -546 M-52 -546 L-56 -514 C-50 -504 -34 -499 -14 -498 M52 -546 L56 -514 C50 -504 34 -499 16 -498" stroke="#15110d" strokeWidth="3.2"/>
        <path d="M-62 -606 C-50 -590 -48 -566 -52 -546 M62 -606 C52 -590 48 -566 52 -546 M-74 -520 C-62 -514 -50 -512 -40 -512 M74 -520 C62 -514 50 -512 42 -512" stroke="#15110d" strokeWidth="2" opacity=".45"/>
        <path d="M-15 -499 C-8 -506 8 -506 16 -499 C20 -490 16 -478 2 -476 C-10 -476 -19 -486 -15 -499Z" fill="#e8d2ab" fillOpacity=".82" stroke="#15110d" strokeWidth="2.2"/><path d="M-5 -502 C-3 -494 -2 -486 -4 -479 M5 -502 C6 -494 6 -486 4 -478" stroke="#15110d" strokeWidth="1.4" opacity=".6"/>
        <path d="M-18 -634 L6 -574 L16 -574 L18 -634" fill="none"/><path d="M-19 -636 C-14 -610 -4 -590 8 -574 M19 -636 C14 -616 6 -600 -2 -590" stroke="#f7ecd2" strokeWidth="7"/><path d="M-24 -634 C-18 -608 -8 -586 6 -570 M24 -634 C19 -612 10 -596 2 -586" stroke="#15110d" strokeWidth="2.4"/>
        <path d="M8 -574 C2 -560 -10 -558 -16 -566 C-12 -578 0 -578 8 -574 C16 -566 26 -562 30 -570 C26 -580 16 -580 8 -574" fill="#a02a1c" stroke="#7d1d12" strokeWidth="1.6"/><path d="M6 -570 C4 -540 -6 -500 -2 -440 C-1 -420 -6 -404 -4 -392 M11 -570 C18 -540 14 -500 22 -456 C24 -440 20 -430 22 -420" stroke="#a02a1c" strokeWidth="7.5"/><path d="M6 -566 C4 -536 -6 -500 -2 -440 M11 -566 C18 -536 14 -500 22 -456" stroke="#6d160d" strokeWidth="1.4" opacity=".6"/>
        </g>
      </>
    }
    head={
      <>
        <g filter="url(#f-soft)">
        <path d="M-13 -668 C-13 -650 -16 -640 -21 -632 C-8 -618 10 -618 21 -632 C16 -640 13 -650 13 -668Z" fill="#e2ca9f" fillOpacity=".82"/><path d="M-14 -664 C-13 -650 -16 -640 -21 -633 M14 -664 C13 -650 16 -640 21 -633" stroke="#3a2b1d" strokeWidth="1.8"/><path d="M-12 -652 C-6 -645 6 -645 12 -652" stroke="#6b5135" strokeWidth="4" opacity=".3"/>
        <path d="M-28 -704 C-29 -738 -16 -752 0 -752 C16 -752 29 -738 28 -704 C27 -682 16 -662 0 -655 C-16 -662 -27 -682 -28 -704Z" fill="url(#f-skin)"/>
        <path d="M-28 -706 C-27 -684 -17 -662 0 -655 C17 -662 27 -684 28 -706" stroke="#3a2b1d" strokeWidth="1.8"/>
        <path d="M-20 -712 C-16 -716 -10 -716 -6 -713 M6 -713 C10 -716 16 -716 20 -712" stroke="#241a12" strokeWidth="1.7"/>
        <path d="M-19 -703 C-15 -706 -10 -706 -6 -702 M6 -702 C10 -706 15 -706 19 -703" stroke="#120d09" strokeWidth="2.1"/><circle cx="-12.4" cy="-702.4" r="1.9" fill="#120d09"/><circle cx="12.4" cy="-702.4" r="1.9" fill="#120d09"/>
        <path d="M-2 -704 C-3 -694 -5 -688 -3 -685 C-1 -684 2 -684 3 -686" stroke="#5a4028" strokeWidth="1.3"/>
        <path d="M-6 -674 C-3 -677 -1 -675 0 -676 C1 -675 3 -677 6 -674 C3 -670 -3 -670 -6 -674Z" fill="#b2402c"/>
        <path d="M-22 -692 C-20 -688 -15 -687 -12 -690 M12 -690 C15 -687 20 -688 22 -692" stroke="#c96a4c" strokeWidth="5" opacity=".16"/>
        </g>
        <g filter="url(#f-ink)">
        <path d="M-30 -694 C-38 -716 -34 -744 0 -752 C-14 -746 -26 -730 -28 -706Z M30 -694 C38 -716 34 -744 0 -752 C14 -746 26 -730 28 -706Z" fill="#120f0c"/>
        <path d="M-32 -700 C-46 -716 -48 -744 -36 -758 L-20 -746 C-28 -734 -31 -716 -30 -700Z M32 -700 C46 -716 48 -744 36 -758 L20 -746 C28 -734 31 -716 30 -700Z" fill="#110e0b"/>
        <path d="M-30 -746 C-56 -746 -70 -764 -60 -784 C-50 -806 -24 -818 6 -817 C40 -817 64 -800 65 -778 C66 -758 46 -744 24 -746 C12 -752 -12 -752 -30 -746Z" fill="#110e0b"/>
        <path d="M-54 -760 C-50 -782 -34 -798 -8 -803 M-40 -752 C-34 -772 -14 -786 10 -788 M-14 -752 C-4 -768 18 -776 40 -772 M-2 -808 C22 -810 46 -800 54 -784 M14 -792 C32 -792 48 -782 52 -768 M22 -750 C34 -752 48 -758 56 -768" stroke="#e8d6b0" strokeWidth="1.7" opacity=".30"/>
        <path d="M40 -756 C50 -752 60 -744 62 -730 M44 -754 C50 -746 52 -736 50 -726" stroke="#a02a1c" strokeWidth="5"/>
        </g>
      </>
    }
  />
)
