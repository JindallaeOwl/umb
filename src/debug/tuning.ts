import { PASTEL } from '../render/palette';
// 타격감과 관련된 수치는 전부 여기 모은다. 디버그 패널이 이 객체를 직접 바꾼다.
export const tuning = {
  menu: {
    heavy: 0.42, // 떠날 때 무거운 정도(목표가 다 가는 데 걸리는 초)
    snap: 15, // 달라붙는 세기(스프링 빠르기)
    damp: 0.5, // 작을수록 더 쫀득하게 지나쳤다 돌아온다
    dist: 20, // 태양까지 거리(m)
    fov: 46,
    side: 0.5, // 태양을 왼쪽으로 미는 정도(화면 절반 = 1)
    down: 0.0, // 태양을 아래로 미는 정도
    tilt: 5, // 화면 기울기(도)
  },
  player: {
    speed: 6.5,
    accel: 60,
    airAccel: 18,
    jumpSpeed: 6.2,
    gravity: 20,
    dashSpeed: 19,
    dashTime: 0.17,
    dashCooldown: 0.55,
    chargeMoveScale: 0.4,
    mouseSensitivity: 0.0022,
  },
  jet: {
    cruise: 8.5, // 그냥 날 때 속도(m/s)
    boost: 46, // Shift를 꾹 눌러 다 올라갔을 때
    boostTime: 1.5, // 거기까지 걸리는 시간
    grip: 3.2, // 방향·속도가 따라붙는 빠르기(작을수록 묵직하고 미끄러짐)
    gripBoost: 2.1, // 부스트 중
    coast: 2.4, // 손을 뗐을 때 멈추는 빠르기
    dash: 24, // 공중 대시
    lift: 2.8, // 멜 때 떠오르는 속도
    bob: 0.16, // 제자리에 떠 있을 때 둥실거림
    bank: 1, // 돌 때 몸이 눕는 정도
    lean: 1, // 옆으로 움직이거나 틀 때 화면 기울기
    fov: 20, // 최고 속도에서 넓어지는 시야(도)
    lines: 0.5, // 집중선
    wind: 0.5, // 바람 소리
    radius: 150, // 마을에서 이만큼 멀어지면 되밀린다
    camDist: 3.1, // 3인칭 카메라가 뒤로 빠지는 거리(m)
    camUp: 0.6, // 눈보다 높은 정도
    camOut: 0.65, // 빠지는 시간(초)
    camIn: 0.45, // 접고 돌아오는 시간
    camHit: 0.11, // 때리거나 잡을 때 눈으로 들어가는 시간
    camStay: 1.2, // 때린 뒤 1인칭에 머무는 시간
    color: 'red', // 제트팩 색 조합(jetpack.ts의 JET_COLORS)
    sound: 0.6, // 펼쳐지는 소리 크기
    engine: 0.5, // 엔진 소리 크기
    flame: 1, // 불줄기 길이
    smoke: 1, // 땅 가까이에서 피는 연기 양
    smokeBelow: 3.5, // 발이 이 높이(m)보다 낮을 때만 연기가 핀다
    ceiling: 115, // 높이 한계(우주는 3단계에서)
  },
  juice: {
    drinkTime: 0.8, // 우클릭을 꾹 누르고 다 마시기까지(초)
    gulps: 3, // 그동안 꿀꺽 횟수
    tilt: 0.6, // 마실수록 캔을 더 기울이는 양(라디안)
    tiltStart: 1.75, // 마시기 시작할 때 기울기(라디안, 90°를 넘기면 바닥이 들림)
    yaw: -0.8, // 마실 때 좌우로 돌림(캔이 비스듬히 입 쪽을 봄. 정면으로 들면 큰 장갑이 캔을 가림)
    mouthX: 0.02, // 마실 때 캔 윗면 자리(손 장면 좌표, 카메라 기준 m)
    mouthY: -0.1,
    mouthZ: -0.3,
    popTime: 1.0, // 뚜껑 따는 동작 길이(초)
    fizz: 14, // 딸 때 탄산 물보라 방울 수(최대 20)
    crackGap: 0.45, // 칙 할 때 스코어 판이 내려앉는 정도(1 = 처음 만든 값, 많이 내려앉는다는 지적)
    popShake: 0.2, // 딸 때 버티며 손이 떨리는 세기(0 = 안 떨림, 1 = 처음 만든 세기). 사용자 결정 0.2
    squeezeOut: 0.6, // 찌그러뜨릴 때 캔이 주먹 양옆으로 밀려 나오며 늘어나는 비율
    endSquash: 0.2, // 삐져나온 끝이 가늘어지는 정도
    wrinkle: 0.4, // 쭈글쭈글 주름 깊이
    flatten: 0.15, // 손바닥 쪽으로 납작하게 눌리는 정도
  },
  super: {
    freeze: 0.34, // 맞는 순간 멈추는 시간(초). 이 동안 흑백 반전 컷이 여러 장 지나간다
    speed: 80, // 날아가는 속도(m/s)
    fovMul: 2.2, // FOV 킥 배율(fx.fovKickMax 기준)
    ringSize: 7, // 충격파 고리 반지름(m)
    blastRadius: 6.5, // 주변 사물·인형을 휩쓰는 반경(m)
    coneLength: 16, // 맞은 순간 때린 방향으로 뻗는 바람 원뿔 길이(m)
    coneRadius: 5, // 원뿔 끝 반지름(m)
    sonicCount: 7, // 날아가는 동안 연달아 터지는 소닉붐 고리 개수
    sonicGap: 0.03, // 소닉붐 고리 간격(초)
    sonicSize: 2.2, // 소닉붐 고리 반지름(m)
    trailWidth: 0.35, // 하얀 리본 꼬리 굵기(m). 굵으면 인형이 가려짐
    trailLife: 0.45, // 꼬리가 남아 있는 시간(초)
    flyTime: 1.8, // 날아가기 시작해 반짝 별이 되기까지(초). 80m/s면 145m쯤(175m 넘으면 무조건 별, 카메라 먼 평면 200m)
    cloudHole: 4, // 구름에 뚫리는 구멍 반지름(m)
    cloudHoleTime: 3.5, // 구멍이 메워지기까지(초)
    sunBlast: 0.3, // 태양 폭발 크기 배율(태양이 큰 설정이라 태양보다 작게. 1이면 줄기 22m)
    sunExplode: true, // 태양 폭발 켜기(끄면 퐁당 리플·방울 왕관만)
    sunPause: 0.5, // 태양에 퐁당 빠진 뒤 폭발까지 정적(초)
    sunLean: 1.2, // 분출이 날아온 방향으로 기우는 정도(0이면 표면에서 곧게)
    starSize: 3, // 반짝 별 크기(m). 145m쯤 멀리서 뜬다(8·6·5는 크다는 지적)
    respawn: 2.6, // 사라진 뒤 제자리에 뿅 하기까지(초)
    aura: 1, // 버프 중 화면 가장자리 기운 세기
    swell: 0.006, // 버프 중 오른손이 물 찬 고무장갑처럼 부푼 두께(m). 손가락은 이만큼만 굵어지고 손바닥은 따로 풍선처럼 커진다
    swellBeat: 0.004, // 심장 박동 때 더 부푸는 두께(m)
    swellSag: 0.15, // 아래쪽이 물 무게로 더 처지는 정도(크면 손바닥 아랫부분만 유독 튀어나와 보였음)
  },
  hands: {
    jiggle: 1, // 점프·착지·대시 반동 세기
    stiffness: 140,
    damping: 6,
    elbowLag: 1.6, // 팔꿈치가 손보다 얼마나 더 크게 휘청이는지
    sideJiggle: 0.25, // 앞뒤·좌우 이동 반동 비율
    fingerFlex: 1, // 손이 멈출 때 손가락이 앞으로 휘청이는 정도
    wristFlex: 1, // 손이 멈출 때 손목이 앞으로 꺾이는 정도
    fingerDrag: 0.15, // 휘두르기 시작할 때 손가락이 뒤로 끌리는 비율 (1이면 실제 물리대로)
    lookSway: 1, // 시점을 돌릴 때 어깨(팔 뿌리)가 밀리는 세기(원래 아주 작다)
    lookWrist: 1, // 그때 손목이 꺾이는 세기
    lookSwayY: 0.35, // 위아래로 볼 때 따라오는 세기(좌우 대비)
    lookSpring: 110, // 손목 스프링 세기(클수록 빠르게 출렁)
    lookDamping: 3.5, // 손목 감쇠(작을수록 오래 띠용~ 출렁인다)
    lookElbow: 1, // 손목이 꺾일 때 팔이 C자로 휘는 정도
  },
  slap: {
    reach: 2.1,
    swingTime: 0.2,
    hitDelay: 0.07,
    comboWindow: 0.55,
    quickStrength: 0.22,
    quickKnockback: 2.2,
    stunPerSlap: 1,
    grabReach: 2.0,
    level1Time: 0.35,
    fullTime: 0.9,
    perfectWindow: 0.15,
    level1Strength: 0.38,
    level2Strength: 0.62,
    perfectStrength: 1.0,
    throwStrength: 0.42,
    launchSpeedMin: 9,
    launchSpeedMax: 36,
    launchLift: 0.16,
  },
  dummy: {
    stunMax: 3,
    stunTime: 3,
    stunDecayDelay: 2,
    flightGravityScale: 0.55,
    flightDamping: 0.25,
    ragdollSpeed: 3.2,
    ragdollTime: 2.2,
    recoverTime: 0.55, // 일어나기 전체 시간
    getUpCrouch: 0.2, // 그중 바닥에서 눌리는 비율
    getUpHop: 0.45, // 튀어 오르는 높이(m)
    shakeTime: 0.5, // 정신 차리며 고개 터는 시간
    shakeSwings: 3.5, // 그동안 좌우로 흔드는 횟수
    eyeRange: 55, // 눈으로 따라보는 범위(도). 넘으면 눈이 끝에 머문다
    eyeAmount: 1, // 눈동자가 움직이는 정도
    eyeSpeed: 10, // 따라가는 빠르기
    shakeAmp: 0.75, // 고개 돌리는 최대 각(라디안)
    maxRagdolls: 6,
    grabHoldFresh: 1.3, // 멀쩡한 적을 잡았을 때 빠져나가기까지 (초)
    grabHoldDazed: 4, // 얼얼한 적을 잡았을 때
    grabHitExtend: 0.35, // 잡은 채로 때릴 때마다 늘어나는 시간
  },
  // 덤비는 고블린(goblin.ts)
  goblin: {
    speed: 3.6, // 다가오는 속도(m/s, 플레이어는 6.5)
    orbitSpeed: 2, // 맴도는 속도
    orbit: 3.1, // 맴도는 거리(m)
    attackers: 2, // 한꺼번에 덤비는 수
    attackGap: 0.45, // 덤비기 시작하는 간격(초)
    cooldownMin: 1.2, // 공격한 뒤 쉬는 시간(초)
    cooldownMax: 2.8,
    stabWind: 0.45, // 찌르기 예고(초)
    stabFrom: 1.7, // 이 거리 안이면 찌르기 시작(m)
    stabReach: 1.75, // 찌르기가 닿는 거리(m)
    stabLunge: 5, // 찌를 때 내딛는 속도(m/s)
    buttWind: 0.6, // 박치기 예고(초)
    buttFrom: 2.3, // 박치기를 시작하는 거리(m)
    buttTo: 4,
    leapSpeed: 10, // 박치기로 날아드는 최고 속도(m/s)
    buttShove: 9, // 박치기에 맞으면 밀려나는 속도(m/s)
    sitChance: 0.6, // 벽에 박은 뒤 엉덩방아를 찧고 앉아 기절할 확률(나머지는 선 채 비틀)
    flopTime: 1.05, // 빗나가 엎어져 있는 시간(초)
    knifeSize: 1,
    corpseTime: 0.9, // 쓰러진 뒤 사라지기까지(초)
    dmgSlap: 1, // 깎이는 체력(고블린 10): 그냥 싸대기
    dmgHeld: 2, // 잡은 채 1단
    dmgCharge: 3, // 2단
    dmgFull: 5, // 풀차지
    dmgParry: 4, // 박치기 받아치기
    parryStrength: 0.7, // 받아칠 때 타격 세기
    dmgWall: 3, // 벽꿍 약
    dmgChip: 6, // 벽꿍 중
    dmgBreak: 9, // 벽꿍 강(뚫림)
    dmgHit: 4, // 날아온 동료·사물에 맞음(날아간 쪽은 절반)
    dmgRubble: 3, // 무너진 벽 조각에 맞음
  },
  // 플레이어 체력
  health: {
    max: 5, // 하트 수
    safe: 0.8, // 맞은 뒤 무적(초)
    dashSafe: 0.2, // 대시 무적(초)
    camKick: 1, // 맞을 때 화면이 꺾이는 세기(0이면 끔)
    waveHeal: 1, // 다 쓰러뜨리면 돌아오는 하트
  },
  // 날아가는 모양 바리에이션: 날릴 때마다 비율대로 하나를 뽑는다
  flight: {
    flail: 1, // 발버둥치며 뒤로 젖혀 날아감
    bullet: 1, // 머리 쪽으로 총알처럼 곧게 날며 길이 방향으로 돎
    tumble: 1, // 팔다리 벌리고 앞뒤로 공중제비
    bulletMinSpeed: 14, // 이보다 느리게 날리면 총알은 뽑지 않는다
    bulletGravity: 0.3, // 총알일 때 중력 배율(낮을수록 곧게 날아감)
    bulletSpinSlow: 3, // 총알 회전: 천천히(rad/s)
    bulletSpinFast: 26, // 총알 회전: 빠르게(rad/s)
    bulletStretch: 0.12, // 총알일 때 길쭉하게 늘어나는 정도
    tumbleSpin: 10, // 공중제비 회전(rad/s)
  },
  collide: {
    breakSpeed: 4,
    breakKeep: 0.72,
    wallSpeed: 6,
    chainTransfer: 0.8,
    chainKeep: 0.45,
    propRespawn: 6, // 부서진 상자·의자가 제자리에 '뿅' 다시 나타나기까지(초)
  },
  // 벽꿍 3단계: 약하면 균열, 중간이면 표면이 깨져 돌 조각이 튐, 세면 벽이 부서지고 뚫고 날아감 (세기 = 벽으로 파고드는 속도 / 32)
  walls: {
    chipFrom: 0.3, // 이 세기부터 표면이 깨져 돌 조각이 튄다
    breakFrom: 0.7, // 이 세기부터 벽을 뚫는다
    breakRadius: 1.5, // 구멍 반지름(m). 세게 맞을수록 조금 더 커진다
    holeJag: 0.35, // 구멍 테두리가 들쭉날쭉한 정도
    archHold: 0, // 받침 없이 옆으로 몇 조각까지 버티나(클수록 아치가 잘 버팀)
    collapseMin: 1.2, // 뚫기 시작하는 세기일 때 구멍 위로 무너지는 높이(m). 아주 세면 꼭대기까지
    collapseDelay: 0.05, // 무너질 때 높이 1m마다 늦게 떨어지는 시간(아래부터 우르르)
    collapseKick: 4, // 가장 세게 뚫을 때 무너지는 조각을 날아간 쪽으로 더 미는 속도(m/s). 약하면 거의 수직
    liveFine: 0.27, // 실시간 벽(정면): 맞은 자리 조각 크기(m)
    liveCoarse: 0.62, // 구멍 가장자리 조각 크기(m)
    liveCrack: 0.045, // 구멍 둘레 금이 벌어진 폭(m)
    liveCollapse: 0.75, // 관통 세기가 이보다 세면 구멍 위쪽까지 무너짐(1이면 안 무너짐)
    brickFrom: 0.8, // 벽돌: 이 세기부터 뚫린다(단단함)
    brickDmg: 1.5, // 벽돌에 꽂혔을 때 피해 배율
    brickKeep: 0.55, // 벽돌을 뚫고 남는 속도 비율
    woodFrom: 0.5, // 나무: 이 세기부터 뚫린다(잘 부서짐)
    woodDmg: 0.7,
    woodKeep: 0.85,
    woodFine: 0.2, // 나무 쪼가리 폭(m)
    woodJag: 0.28, // 부러진 끝이 들쭉날쭉한 길이(m). 구멍은 날아온 몸 크기 + 이만큼
    woodSmoke: 0.5, // 나무를 뚫을 때 연기 크기(구멍이 작으니 작게)
    woodGrain: 4, // 결 방향으로 길쭉한 정도
    breakKeep: 0.7, // 벽을 뚫고 나서 남는 비행 속도 비율
    pieceSpeed: 1, // 벽 조각이 날아가는 세기
    restoreTime: 4, // 구멍이 다시 메워지기까지 (초)
    respawnDelay: 1.2, // 밖으로 나간 허수아비가 바닥에 누운 뒤 사라지기까지 (초)
  },
  smoke: {
    popTime: 0.18, // 뿅 하고 부푸는 데 걸리는 비율(수명 대비)
    dissolveStart: 0.3, // 수명의 이 비율부터 깎여 나가기 시작
    dissolveCurve: 0.8, // 1보다 작으면 초반에 빨리, 크면 끝에 몰아서 깎인다
    dissolveShrink: 0.35, // 깎이는 동안 같이 줄어드는 정도
    noiseScale: 5, // 구멍 무늬 촘촘함 (클수록 작은 구멍 여럿)
    edge: 0.08, // 깎이는 가장자리 어두운 띠 두께
    edgeShade: 0.72, // 그 띠의 밝기
    shadeCut: -0.15, // 이보다 빛을 덜 받는 면(아랫면)만 그늘 (-1이면 그늘 없음)
    shadeDark: 0.8, // 그늘 밝기
    litBright: 1, // 밝은 면 밝기
    compress: 1, // 1단계 압축 덩어리 크기 (0이면 끔)
    compressBright: 1.35, // 압축 덩어리 밝기
    ringSize: 4, // 가장 셀 때(관통) 벽면 고리 지름(m). 약할수록 작아진다
    ringAmount: 1, // 고리 덩어리 수 배율
    slamSize: 0.8, // 벽꿍 중(안 뚫릴 때) 연기 전체 크기 배율
    slamCurve: 1.6, // 벽꿍 중 세기 곡선 (클수록 약한 건 더 작고, 뚫기 직전에만 커짐)
    ringBrake: 14, // 퍼지는 속도와 급제동 (클수록 순식간에 퍼지고 확 멈춤)
    curl: 14, // 방 쪽으로 말려 나오는 소용돌이 세기
    spreadOut: 1, // 고리가 안에서 밖으로 퍼지는 정도 (0이면 예전처럼 순식간에 팡, 1이면 작게 시작해 퍼지며 부풂)
    awayFromWall: 0.4, // 연기가 방 쪽으로 밀려·말려 나오는 정도 (1이면 예전, 작을수록 벽에 붙음)
    breachSize: 7, // 관통(벽 뚫을 때) 앞면 도넛 지름(m)
    breachLinger: 1.9, // 관통 연기가 머무는 시간 배율(클수록 자욱하게 오래)
    jetLength: 6, // 관통 뒷면 제트 길이(m)
    punchDelay: 0.15, // 관통 뒤 궤적 연기가 뻥 뚫리기까지 (초, 히트스톱 풀린 뒤)
    punchRadius: 1.3, // 뚫리는 굵기(반지름 m, 0이면 끔)
    punchLen: 3, // 구멍에서 방 쪽으로 뚫리는 길이(m). 벽 너머로는 0.7배
    punchPush: 1, // 연기가 바깥으로 밀려나는 거리(m)
    punchFade: 0.3, // 뚫린 자리 연기가 사라지는 시간(초)
    punchRing: 1, // 구멍 앞 작은 고리 크기 (0이면 끔)
    trailSize: 1, // 파편 연기 꼬리 크기 (0이면 끔)
    trailEvery: 0.035, // 꼬리 방울 간격(초)
    trailSpeed: 4, // 이 속도보다 빠른 파편만 꼬리를 남긴다
  },
  marks: {
    size: 0.21, // 손자국 길이(m, 허수아비 크기 1 기준). 장갑 실제 길이와 같게
    roll: 1.1, // 손자국 돌림 각 무작위 범위(±라디안)
    sizeStrength: 0.06, // 세게 맞을수록 더 커지는 양
    handTime: 5, // 손자국이 또렷하게 남는 시간(초)
    handFade: 2, // 손자국이 옅어지는 시간
    bruisePerHit: 1, // 맞을 때마다 쌓이는 멍(× 타격 세기)
    bruiseFrom: 0.55, // 멍이 보이기 시작하는 누적량
    bruiseMax: 2.5,
    bruiseTime: 25, // 멍이 남는 시간
    bruiseFade: 4,
    mergeDist: 0.45, // 이 거리(손 길이 배율) 안을 또 맞으면 같은 자리로 친다
    swell: 0.05, // 부어오르는 높이(손 길이 배율)
  },
  // 색감·명암
  incursion: {
    size: 96, // 하늘에서 차지하는 각도(도). 화면 세로가 78도
    azimuth: -42, // 정면(-z)에서 오른쪽으로 몇 도
    height: 40, // 지구 가운데의 높이(도)
    lat: 18, // 우리를 마주 보는 자리
    lon: 24,
    roll: -20, // 북극 기울기
    frontLight: 1.15, // 클수록 밤인 쪽이 줄어든다
    mood: 0.6, // 땅의 빛이 붉게 물드는 정도
  },
  look: {
    colored: true, // 색 있는 명암(끄면 예전 모습)
    skyColor: PASTEL ? '#c4c6f4' : '#b4b6ef', // 반구광 위쪽(위를 향한 면)
    shadeColor: PASTEL ? '#9088c8' : '#6b5fa3', // 반구광 아래쪽 = 그림자 쪽 색
    ambient: PASTEL ? 1.85 : 1.5, // 파스텔은 그림자 쪽도 밝게 띄운다 // 반구광 세기(그림자 쪽 밝기)
    sunColor: '#fff0da', // 햇빛(밝은 쪽은 따뜻하게)
    sun: 2.7,
    rampDark: 0, // 어두운 면이 받는 햇빛(0~255). 0이면 드리운 그림자와 같은 색
    rampMid: 150, // 중간 면
  },
  fx: {
    timeScale: 1, // 개발용: 게임 전체를 느리게(1 = 보통). 개발 모드에서 T 키로 0.2배 ↔ 1배
    outlines: true, // 모든 외곽선(디버그용 끄기)
    hitstop: true,
    quickHitstop: false, // 그냥 싸대기에도 히트스톱(끄면 멱살 잡고 차지한 싸대기에만)
    chargeHitstopMul: 1.3, // 차지 싸대기 히트스톱 배율
    hitstopMin: 0.03,
    hitstopMax: 0.15,
    impactFrame: true,
    impactFrameThreshold: 0.8,
    impactFrameTime: 0.06,
    shockwave: true,
    shake: true,
    shakeMax: 0.9,
    fovKick: true,
    fovKickMax: 14,
    slowmo: true,
    slowmoThreshold: 0.9,
    slowmoScale: 0.3,
    slowmoTime: 0.4,
    reaction: true,
    particles: true,
    decals: true,
    bloodAmount: 1, // 피 방울 양 배율
    bloodFrom: 0.5, // 이 세기부터 한 대로도 피가 난다(그냥 싸대기는 0.22)
    bloodBruise: 0.8, // 같은 자리 멍 누적이 이만큼 넘으면 피가 나기 시작(그냥 싸대기 4대쯤)
    bloodBruiseFull: 2, // 이만큼 쌓이면 피가 가장 많이
    bloodSize: 1, // 바닥 핏자국 크기 배율
    bloodGrow: 0.22, // 핏자국이 퍼지는 시간(초)
    bloodPool: 0.35, // 바닥 피가 겹칠 때 웅덩이로 번지는 정도 (0이면 튄 자국만)
    bloodCorner: 0.09, // 벽과 바닥 피가 이어진 모서리를 둥글게 메우는 크기(m, 0이면 끔)
    bloodCornerShade: 0.05, // 그 안쪽의 어두운 정도
    bloodColor: '#b3141f', // 묻은 피 색
    bloodDry: '#7a0e16', // 마른 피 색(2~16초에 걸쳐 바뀜)
    speedLines: true,
    sound: true,
    volume: 0.8,
    dashVolume: 1, // 대시 '휙' 크기
    room: 0.22, // 방 울림 섞는 양
    chargeAir: 0.35, // 차지 '쉬이익' 바람 소리 크기
    chargeClick: 0.35, // 차지 '끼릭끼릭' 태엽 소리 크기
    wallSlamFrom: 0.25, // 벽꿍 세기가 이 값을 넘으면 묵직한 '쾅'이 섞이기 시작
    wallBoomFrom: 0.85, // 벽(나무 빼고)을 이 세기쯤부터 뚫을 때만 폭발 '콰앙'
    boomGap: 1.5, // 폭발음이 한 번 나면 이 시간(초) 동안은 다시 안 남
    wallBreakVolume: 2.4, // 벽 재질별 깨지는 소리 크기
    airPopVolume: 0.4, // 구멍이 뻥 뚫릴 때 공기 '펑' 크기
    soundSpread: 1, // 1 = 맞은 위치에서 소리가 남(좌우 위치), 0 = 화면 정중앙
  },
};

export type Tuning = typeof tuning;
