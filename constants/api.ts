/*
  ⚠ 서버 주소는 **여기 한 군데가 아니다.** 바꿀 때 아래를 전부 같이 고칠 것.

    app/(auth)/index.tsx            const API_BASE_URL
    app/CarEvaluationSheet.tsx      const API_BASE_URL
    app/DiagnosisInspection.legacy.tsx  const API_BASE_URL
    app/inspection/[id].tsx         fetch 안에 직접
    app/KakaoMapScreen.tsx          WebView baseUrl (카카오 지도 도메인 등록값과 같아야 한다)
    hooks/useLocationTracking.ts    const API
    utils/carBrand.ts               로고 정적파일 주소

  찾는 법:  grep -rn "carvior\." app constants hooks utils

  ⚠ 이 주소는 **앱 설치본 안에 박힌다.** 서버에서 바꿀 수 없고, 이 앱에는
    expo-updates 가 없어서 OTA 로도 못 바꾼다. 주소가 죽으면 앱이 통째로
    멈추고, 새 빌드를 스토어에 올려 사용자가 업데이트를 깔아야 살아난다.
    2026-12-28 carvior.store 만료 때 실제로 그 일이 났다.
*/
export const API_BASE_URL = 'https://carvior.kr/api/v1';
// https://developers.kakao.com > 앱 키 > REST API 키
export const KAKAO_REST_API_KEY = '5d73c6482159874735a29becf6849e11';
// https://developers.kakao.com > 앱 키 > JavaScript 키
export const KAKAO_JS_API_KEY = '07167fd0b608cd135c3b6b18a166ba66';