"""鉴权接口集成测试：注册、登录、登出与当前用户。"""

from app.security import verify_password


async def _register(client, username: str = "alice", password: str = "secret123"):
    """通过 HTTP 接口注册一个用户，返回响应对象。"""
    return await client.post(
        "/api/auth/register", json={"username": username, "password": password}
    )


async def test_register_sets_cookie_and_returns_user(client):
    """注册成功返回 201 与用户名，并在响应头下发 HttpOnly 会话 Cookie。"""
    resp = await _register(client)

    assert resp.status_code == 201
    assert resp.json()["username"] == "alice"
    set_cookie = resp.headers.get("set-cookie", "")
    assert "session=" in set_cookie
    assert "HttpOnly" in set_cookie


async def test_register_duplicate_username_400(client):
    """重复用户名注册返回 400，错误信息包含“已存在”。"""
    assert (await _register(client)).status_code == 201

    resp = await _register(client)

    assert resp.status_code == 400
    assert "已存在" in resp.json()["detail"]


async def test_register_password_over_72_bytes_400(client):
    """73 字节的纯 ASCII 密码在注册时被直接拒绝（Review Focus 3）。"""
    resp = await _register(client, password="a" * 73)

    assert resp.status_code == 400
    assert "72" in resp.json()["detail"]


async def test_register_password_over_72_bytes_multibyte_400(client):
    """25 个汉字仅 25 字符但占 75 字节，必须按字节拒绝，否则会证明检查看的是字符数。"""
    password = "密" * 25
    assert len(password) == 25
    assert len(password.encode("utf-8")) == 75

    resp = await _register(client, password=password)

    assert resp.status_code == 400
    assert "72" in resp.json()["detail"]


def test_verify_password_none_hash_returns_false():
    """库中 password_hash 为 NULL 时按校验失败处理，而不是抛出 500。"""
    assert verify_password("secret123", None) is False


async def test_register_password_too_short_422(client):
    """少于 6 个字符的密码由 pydantic 拦截，返回 422。"""
    resp = await _register(client, password="12345")

    assert resp.status_code == 422


async def test_login_wrong_password_401_generic(client):
    """密码错误返回 401，文案为统一的“用户名或密码错误”。"""
    await _register(client)

    resp = await client.post(
        "/api/auth/login", json={"username": "alice", "password": "wrong-password"}
    )

    assert resp.status_code == 401
    assert resp.json()["detail"] == "用户名或密码错误"


async def test_login_unknown_user_same_message(client):
    """不存在的用户与密码错误返回完全相同的 401 文案，避免枚举用户名。"""
    wrong_password = await client.post(
        "/api/auth/login", json={"username": "nobody", "password": "wrong-password"}
    )
    await _register(client)
    wrong_password_existing = await client.post(
        "/api/auth/login", json={"username": "alice", "password": "wrong-password"}
    )

    assert wrong_password.status_code == 401
    assert wrong_password_existing.status_code == 401
    assert wrong_password.json()["detail"] == "用户名或密码错误"
    assert wrong_password.json()["detail"] == wrong_password_existing.json()["detail"]


async def test_me_without_cookie_401(client):
    """未携带会话 Cookie 访问 /me 返回 401“未登录”。"""
    resp = await client.get("/api/auth/me")

    assert resp.status_code == 401
    assert resp.json()["detail"] == "未登录"


async def test_me_with_tampered_cookie_401(client):
    """伪造或损坏的 session 令牌按未登录处理。"""
    await _register(client)
    client.cookies.set("session", "abc")

    resp = await client.get("/api/auth/me")

    assert resp.status_code == 401
    assert resp.json()["detail"] == "未登录"


async def test_me_with_cookie_returns_user(client):
    """注册后携带 Cookie 访问 /me 返回当前用户。"""
    await _register(client)

    resp = await client.get("/api/auth/me")

    assert resp.status_code == 200
    assert resp.json()["username"] == "alice"


async def test_logout_clears_cookie(client):
    """登出返回 204，并通过 Max-Age=0 让浏览器立即失效会话 Cookie。"""
    await _register(client)

    resp = await client.post("/api/auth/logout")

    assert resp.status_code == 204
    assert "Max-Age=0" in resp.headers.get("set-cookie", "")
