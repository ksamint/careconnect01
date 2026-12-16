// API endpoint. Release builds must use HTTPS on a domain registered in the
// mini-program console; local `http://127.0.0.1` works only in the developer tools.
// `devLogin` signs in through POST /api/v1/auth/dev (server started with AUTH_DEV=1);
// it is ignored outside the developer tools.
export const config = {
  apiBase: "http://127.0.0.1:8790",
  devLogin: "",
}
