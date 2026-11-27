from datetime import datetime, timedelta, timezone
from io import BytesIO
import logging
import mimetypes
import os
from pathlib import Path
import re
import secrets
import sqlite3
from typing import Literal
from urllib.parse import urlsplit

import jwt
from fastapi import (
    Depends,
    FastAPI,
    File,
    Form,
    HTTPException,
    Request,
    Response,
    UploadFile,
    status,
)
from fastapi.responses import FileResponse, JSONResponse
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer
from fastapi.staticfiles import StaticFiles
from PIL import Image, ImageOps, UnidentifiedImageError
from pydantic import BaseModel, Field, field_validator
from pwdlib import PasswordHash

from backend.database import (
    DATABASE_PATH,
    count_unread_messages,
    create_listing,
    create_message,
    create_or_get_conversation,
    create_user,
    get_conversation_messages,
    get_user_by_email,
    get_user_by_id,
    initialize_database,
    list_conversations,
    list_listings,
    list_user_listings,
    set_featured,
)


BASE_DIR = Path(__file__).resolve().parents[1]
UPLOAD_DIR = Path(
    os.environ.get("LUQTA_UPLOAD_DIR", str(DATABASE_PATH.parent / "uploads"))
).resolve()
MAX_UPLOAD_BYTES = 5 * 1024 * 1024
MAX_UPLOAD_IMAGES = 5
MAX_IMAGE_PIXELS = 24_000_000
IMAGE_FORMATS = {
    "JPEG": ("image/jpeg", "jpg"),
    "PNG": ("image/png", "png"),
    "WEBP": ("image/webp", "webp"),
}
IS_PRODUCTION = os.environ.get("LUQTA_ENV", "development").lower() == "production"
AUTH_COOKIE_NAME = "luqta_session"
cookie_secure_setting = os.environ.get("LUQTA_COOKIE_SECURE")
if cookie_secure_setting not in (None, "true", "false"):
    raise RuntimeError("LUQTA_COOKIE_SECURE must be either true or false.")
COOKIE_SECURE = (
    IS_PRODUCTION
    if cookie_secure_setting is None
    else cookie_secure_setting == "true"
)
logger = logging.getLogger(__name__)
mimetypes.add_type("text/javascript", ".js", strict=True)
initialize_database()
UPLOAD_DIR.mkdir(parents=True, exist_ok=True)

app = FastAPI(
    title="Luqta Marketplace API",
    version="0.1.0",
    docs_url=None if IS_PRODUCTION else "/docs",
    redoc_url=None if IS_PRODUCTION else "/redoc",
    openapi_url=None if IS_PRODUCTION else "/openapi.json",
)
password_hash = PasswordHash.recommended()
bearer_scheme = HTTPBearer(auto_error=False)
JWT_ALGORITHM = "HS256"
ACCESS_TOKEN_HOURS = 12


@app.middleware("http")
async def apply_security_headers(request: Request, call_next):
    response = None
    if request.method not in {"GET", "HEAD", "OPTIONS"}:
        origin = request.headers.get("origin")
        request_host = request.headers.get("host", "").lower()
        has_session_cookie = AUTH_COOKIE_NAME in request.cookies
        origin_host = ""
        if origin:
            try:
                origin_host = urlsplit(origin).netloc.lower()
            except ValueError:
                pass
        if origin and (not origin_host or origin_host != request_host):
            response = JSONResponse(
                status_code=status.HTTP_403_FORBIDDEN,
                content={"detail": "الطلب من مصدر غير مسموح"},
            )
        elif has_session_cookie and not origin:
            response = JSONResponse(
                status_code=status.HTTP_403_FORBIDDEN,
                content={"detail": "يلزم مصدر الطلب للتحقق من الجلسة"},
            )

    if response is None:
        response = await call_next(request)

    response.headers["Content-Security-Policy"] = (
        "default-src 'self'; img-src 'self' https: data: blob:; "
        "script-src 'self'; style-src 'self' https://fonts.googleapis.com; "
        "font-src 'self' https://fonts.gstatic.com data:; "
        "connect-src 'self'; base-uri 'self'; form-action 'self'; "
        "frame-ancestors 'none'; object-src 'none'"
    )
    response.headers["X-Content-Type-Options"] = "nosniff"
    response.headers["X-Frame-Options"] = "DENY"
    response.headers["Referrer-Policy"] = "strict-origin-when-cross-origin"
    response.headers["Permissions-Policy"] = (
        "camera=(), microphone=(), geolocation=()"
    )
    if IS_PRODUCTION:
        response.headers["Strict-Transport-Security"] = (
            "max-age=31536000; includeSubDomains"
        )
    return response


def load_secret_key() -> str:
    configured_secret = os.environ.get("LUQTA_SECRET_KEY")
    if configured_secret:
        if len(configured_secret) < 32:
            raise RuntimeError("LUQTA_SECRET_KEY must contain at least 32 characters.")
        return configured_secret

    if IS_PRODUCTION:
        raise RuntimeError("Set LUQTA_SECRET_KEY before starting in production.")

    secret_path = DATABASE_PATH.with_suffix(".jwt-secret")
    secret_path.parent.mkdir(parents=True, exist_ok=True)
    if secret_path.exists():
        return secret_path.read_text(encoding="utf-8").strip()

    generated_secret = secrets.token_urlsafe(48)
    try:
        secret_path.write_text(generated_secret, encoding="utf-8")
    except OSError as error:
        raise RuntimeError(
            "Set LUQTA_SECRET_KEY because the local key file could not be created."
        ) from error
    logger.warning(
        "Using a generated local JWT key. Set LUQTA_SECRET_KEY for stable deployments."
    )
    return generated_secret


JWT_SECRET = load_secret_key()


class RegisterRequest(BaseModel):
    name: str = Field(min_length=2, max_length=50)
    email: str = Field(min_length=5, max_length=254)
    phone: str = Field(pattern=r"^[+\d\s()-]{8,20}$")
    password: str = Field(min_length=8, max_length=128)

    @field_validator("name")
    @classmethod
    def normalize_name(cls, value: str) -> str:
        normalized = value.strip()
        if len(normalized) < 2:
            raise ValueError("أدخل اسماً من حرفين على الأقل")
        return normalized

    @field_validator("email")
    @classmethod
    def normalize_email(cls, value: str) -> str:
        normalized = value.strip().lower()
        if not re.fullmatch(r"[^@\s]+@[^@\s]+\.[^@\s]+", normalized):
            raise ValueError("أدخل بريداً إلكترونياً صالحاً")
        return normalized

    @field_validator("phone")
    @classmethod
    def normalize_phone(cls, value: str) -> str:
        digits = re.sub(r"\D", "", value)
        if not 8 <= len(digits) <= 15:
            raise ValueError("أدخل رقم هاتف صالحاً")
        if digits.startswith("00"):
            return digits[2:]
        if digits.startswith("0"):
            return f"963{digits[1:]}"
        if digits.startswith("963"):
            return digits
        return f"963{digits}"


class LoginRequest(BaseModel):
    email: str = Field(min_length=5, max_length=254)
    password: str = Field(min_length=1, max_length=128)

    @field_validator("email")
    @classmethod
    def normalize_email(cls, value: str) -> str:
        normalized = value.strip().lower()
        if not re.fullmatch(r"[^@\s]+@[^@\s]+\.[^@\s]+", normalized):
            raise ValueError("أدخل بريداً إلكترونياً صالحاً")
        return normalized


class UserRead(BaseModel):
    id: str
    name: str
    email: str
    phone: str


class ListingCreate(BaseModel):
    title: str = Field(min_length=3, max_length=80)
    category: Literal["cars", "homes", "phones", "furniture", "services"]
    city: str = Field(min_length=2, max_length=50)
    price: int = Field(gt=0)
    condition: Literal["جديد", "مستعمل"]
    image: str = Field(max_length=1000)
    images: list[str] = Field(default_factory=list, max_length=MAX_UPLOAD_IMAGES)
    description: str = Field(min_length=5, max_length=1000)

    @field_validator("title", "city", "description")
    @classmethod
    def trim_required_text(cls, value: str) -> str:
        normalized = value.strip()
        if not normalized:
            raise ValueError("هذا الحقل مطلوب")
        return normalized


class ListingRead(ListingCreate):
    id: str
    posted: str
    featured: bool
    verified: bool
    seller: str
    phone: str
    seller_account_id: str | None


class FeatureUpdate(BaseModel):
    featured: bool


class ConversationCreate(BaseModel):
    listing_id: str = Field(min_length=1, max_length=100)


class ConversationRead(BaseModel):
    id: str
    listing_id: str
    listing_title: str
    listing_image: str
    counterpart_id: str
    counterpart_name: str
    latest_message: str
    latest_at: str
    unread_count: int


class MessageCreate(BaseModel):
    body: str = Field(min_length=1, max_length=2000)

    @field_validator("body")
    @classmethod
    def trim_body(cls, value: str) -> str:
        normalized = value.strip()
        if not normalized:
            raise ValueError("اكتب رسالة قبل الإرسال")
        return normalized


class MessageRead(BaseModel):
    id: int
    conversation_id: str
    sender_id: str
    sender_name: str
    body: str
    created_at: str
    is_mine: bool


class UnreadCount(BaseModel):
    unread_count: int


def user_response(user: dict[str, str]) -> UserRead:
    return UserRead(
        id=user["id"],
        name=user["name"],
        email=user["email"],
        phone=user["phone"],
    )


def create_access_token(user_id: str) -> str:
    expires_at = datetime.now(timezone.utc) + timedelta(hours=ACCESS_TOKEN_HOURS)
    return jwt.encode(
        {"sub": user_id, "exp": expires_at},
        JWT_SECRET,
        algorithm=JWT_ALGORITHM,
    )


def get_current_user(
    request: Request,
    credentials: HTTPAuthorizationCredentials | None = Depends(bearer_scheme),
) -> dict[str, str]:
    unauthorized = HTTPException(
        status_code=status.HTTP_401_UNAUTHORIZED,
        detail="يلزم تسجيل الدخول للمتابعة",
        headers={"WWW-Authenticate": "Bearer"},
    )
    token = (
        credentials.credentials
        if credentials and credentials.scheme.lower() == "bearer"
        else request.cookies.get(AUTH_COOKIE_NAME)
    )
    if not token:
        raise unauthorized
    try:
        payload = jwt.decode(
            token,
            JWT_SECRET,
            algorithms=[JWT_ALGORITHM],
        )
        user_id = payload.get("sub")
        if not isinstance(user_id, str):
            raise unauthorized
    except jwt.PyJWTError as error:
        raise unauthorized from error

    user = get_user_by_id(user_id)
    if user is None:
        raise unauthorized
    return user


def issue_token(user: dict[str, str], response: Response) -> UserRead:
    response.set_cookie(
        key=AUTH_COOKIE_NAME,
        value=create_access_token(user["id"]),
        max_age=ACCESS_TOKEN_HOURS * 60 * 60,
        httponly=True,
        secure=COOKIE_SECURE,
        samesite="lax",
        path="/",
    )
    response.headers["Cache-Control"] = "no-store"
    return user_response(user)


@app.get("/api/health")
def health_check() -> dict[str, str]:
    return {"status": "ok"}


@app.post(
    "/api/auth/register",
    response_model=UserRead,
    status_code=status.HTTP_201_CREATED,
)
def register(payload: RegisterRequest, response: Response) -> UserRead:
    try:
        user = create_user(
            name=payload.name.strip(),
            email=payload.email,
            phone=payload.phone.strip(),
            password_hash=password_hash.hash(payload.password),
        )
    except sqlite3.IntegrityError as error:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="هذا البريد الإلكتروني مسجل مسبقاً",
        ) from error
    return issue_token(user, response)


@app.post("/api/auth/login", response_model=UserRead)
def login(payload: LoginRequest, response: Response) -> UserRead:
    user = get_user_by_email(payload.email)
    if user is None or not password_hash.verify(
        payload.password, user["password_hash"]
    ):
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="البريد الإلكتروني أو كلمة المرور غير صحيحة",
            headers={"WWW-Authenticate": "Bearer"},
        )
    return issue_token(user, response)


@app.post("/api/auth/logout", status_code=status.HTTP_204_NO_CONTENT)
def logout(response: Response) -> None:
    response.delete_cookie(
        key=AUTH_COOKIE_NAME,
        httponly=True,
        secure=COOKIE_SECURE,
        samesite="lax",
        path="/",
    )
    response.headers["Cache-Control"] = "no-store"


@app.get("/api/auth/me", response_model=UserRead)
def get_me(user: dict[str, str] = Depends(get_current_user)) -> UserRead:
    return user_response(user)


@app.get("/api/listings", response_model=list[ListingRead])
def get_listings() -> list[dict]:
    return list_listings()


@app.get("/api/account/listings", response_model=list[ListingRead])
def get_my_listings(
    user: dict[str, str] = Depends(get_current_user),
) -> list[dict]:
    return list_user_listings(user["id"])


@app.post(
    "/api/listings",
    response_model=ListingRead,
    status_code=status.HTTP_201_CREATED,
)
def post_listing(
    payload: ListingCreate,
    user: dict[str, str] = Depends(get_current_user),
) -> dict:
    values = payload.model_dump()
    values["seller"] = user["name"]
    values["phone"] = user["phone"]
    return create_listing(values, user["id"])


async def store_uploaded_image(upload: UploadFile) -> tuple[str, Path]:
    contents = await upload.read(MAX_UPLOAD_BYTES + 1)
    if len(contents) > MAX_UPLOAD_BYTES:
        raise HTTPException(
            status_code=413,
            detail="يجب ألا يتجاوز حجم الصورة ٥ ميغابايت",
        )

    try:
        with Image.open(BytesIO(contents)) as image:
            image_format = image.format
            image.verify()
        if image_format not in IMAGE_FORMATS:
            raise HTTPException(
                status_code=status.HTTP_415_UNSUPPORTED_MEDIA_TYPE,
                detail="الصيغ المدعومة هي JPG وPNG وWebP",
            )
        expected_content_type, extension = IMAGE_FORMATS[image_format]
        if upload.content_type != expected_content_type:
            raise HTTPException(
                status_code=status.HTTP_415_UNSUPPORTED_MEDIA_TYPE,
                detail="نوع ملف الصورة غير متوافق مع محتواه",
            )
        with Image.open(BytesIO(contents)) as image:
            if image.width * image.height > MAX_IMAGE_PIXELS:
                raise HTTPException(
                    status_code=413,
                    detail="أبعاد الصورة كبيرة جداً",
                )
            image = ImageOps.exif_transpose(image)
            image.thumbnail((2560, 2560))
            sanitized = BytesIO()
            options = {"optimize": True}
            if image_format == "JPEG":
                if image.mode not in ("RGB", "L", "CMYK"):
                    image = image.convert("RGB")
                options = {"quality": 88, "optimize": True}
            elif image_format == "WEBP":
                options = {"quality": 88, "method": 5}
            image.save(sanitized, format=image_format, **options)
    except (UnidentifiedImageError, OSError, Image.DecompressionBombError) as error:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="تعذر قراءة الصورة؛ اختر ملف صورة صالحاً",
        ) from error

    filename = f"{secrets.token_hex(16)}.{extension}"
    destination = UPLOAD_DIR / filename
    try:
        destination.write_bytes(sanitized.getvalue())
    except OSError as error:
        logger.exception("تعذر حفظ ملف صورة مرفوع")
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail="تعذر حفظ الصورة على الخادم",
        ) from error
    return f"/uploads/{filename}", destination


def remove_uploaded_images(paths: list[Path]) -> None:
    for path in paths:
        try:
            path.unlink(missing_ok=True)
        except OSError:
            logger.exception("تعذر حذف صورة مرفوعة غير مرتبطة بإعلان")


@app.post(
    "/api/listings/with-images",
    response_model=ListingRead,
    status_code=status.HTTP_201_CREATED,
)
async def post_listing_with_images(
    title: str = Form(..., min_length=3, max_length=80),
    category: Literal["cars", "homes", "phones", "furniture", "services"] = Form(...),
    city: str = Form(..., min_length=2, max_length=50),
    price: int = Form(..., gt=0),
    condition: Literal["جديد", "مستعمل"] = Form(...),
    description: str = Form(..., min_length=5, max_length=1000),
    images: list[UploadFile] = File(...),
    user: dict[str, str] = Depends(get_current_user),
) -> dict:
    if not 1 <= len(images) <= MAX_UPLOAD_IMAGES:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            detail=f"اختر من صورة واحدة إلى {MAX_UPLOAD_IMAGES} صور",
        )

    payload = ListingCreate.model_validate(
        {
            "title": title,
            "category": category,
            "city": city,
            "price": price,
            "condition": condition,
            "image": "",
            "description": description,
        }
    )
    stored_paths: list[Path] = []
    try:
        image_urls = []
        for upload in images:
            image_url, stored_path = await store_uploaded_image(upload)
            image_urls.append(image_url)
            stored_paths.append(stored_path)
        values = payload.model_dump()
        values["images"] = image_urls
        values["seller"] = user["name"]
        values["phone"] = user["phone"]
        return create_listing(values, user["id"])
    except HTTPException:
        remove_uploaded_images(stored_paths)
        raise
    except sqlite3.Error as error:
        remove_uploaded_images(stored_paths)
        logger.exception("تعذر حفظ إعلان يتضمن صوراً")
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail="تعذر حفظ الإعلان",
        ) from error


@app.patch("/api/listings/{listing_id}/featured", response_model=ListingRead)
def update_featured(
    listing_id: str,
    payload: FeatureUpdate,
    user: dict[str, str] = Depends(get_current_user),
) -> dict:
    listing = set_featured(listing_id, payload.featured, user["id"])
    if listing is None:
        raise HTTPException(status_code=404, detail="الإعلان غير موجود أو لا تملكه")
    return listing


@app.get("/api/conversations", response_model=list[ConversationRead])
def get_conversations(
    user: dict[str, str] = Depends(get_current_user),
) -> list[dict]:
    return list_conversations(user["id"])


@app.get("/api/messages/unread-count", response_model=UnreadCount)
def get_unread_count(
    user: dict[str, str] = Depends(get_current_user),
) -> UnreadCount:
    return UnreadCount(unread_count=count_unread_messages(user["id"]))


@app.post(
    "/api/conversations",
    response_model=ConversationRead,
    status_code=status.HTTP_201_CREATED,
)
def start_conversation(
    payload: ConversationCreate,
    user: dict[str, str] = Depends(get_current_user),
) -> dict:
    conversation = create_or_get_conversation(payload.listing_id, user["id"])
    if conversation is None:
        raise HTTPException(
            status_code=404,
            detail="لا يمكن بدء محادثة لهذا الإعلان",
        )
    return next(
        item
        for item in list_conversations(user["id"])
        if item["id"] == conversation["id"]
    )


@app.get(
    "/api/conversations/{conversation_id}/messages",
    response_model=list[MessageRead],
)
def get_messages(
    conversation_id: str,
    user: dict[str, str] = Depends(get_current_user),
) -> list[dict]:
    messages = get_conversation_messages(conversation_id, user["id"])
    if messages is None:
        raise HTTPException(status_code=404, detail="المحادثة غير موجودة")
    return messages


@app.post(
    "/api/conversations/{conversation_id}/messages",
    response_model=MessageRead,
    status_code=status.HTTP_201_CREATED,
)
def post_message(
    conversation_id: str,
    payload: MessageCreate,
    user: dict[str, str] = Depends(get_current_user),
) -> dict:
    message = create_message(conversation_id, user["id"], payload.body)
    if message is None:
        raise HTTPException(status_code=404, detail="المحادثة غير موجودة")
    return message


@app.get("/", include_in_schema=False)
@app.get("/index.html", include_in_schema=False)
def frontend_index() -> FileResponse:
    return FileResponse(BASE_DIR / "index.html")


@app.get("/styles.css", include_in_schema=False)
def frontend_styles() -> FileResponse:
    return FileResponse(BASE_DIR / "styles.css", media_type="text/css")


@app.get("/no-image.svg", include_in_schema=False)
def fallback_image() -> FileResponse:
    return FileResponse(BASE_DIR / "no-image.svg", media_type="image/svg+xml")


@app.get("/manifest.webmanifest", include_in_schema=False)
def frontend_manifest() -> FileResponse:
    return FileResponse(
        BASE_DIR / "manifest.webmanifest",
        media_type="application/manifest+json",
    )


@app.get("/sw.js", include_in_schema=False)
def frontend_service_worker() -> FileResponse:
    return FileResponse(BASE_DIR / "sw.js", media_type="text/javascript")


app.mount("/src", StaticFiles(directory=BASE_DIR / "src"), name="frontend-scripts")
app.mount("/icons", StaticFiles(directory=BASE_DIR / "icons"), name="app-icons")
app.mount("/uploads", StaticFiles(directory=UPLOAD_DIR), name="uploaded-images")
