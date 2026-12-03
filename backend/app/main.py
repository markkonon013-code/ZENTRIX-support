from contextlib import asynccontextmanager
from typing import Annotated
from pathlib import Path

from fastapi import Depends, FastAPI, HTTPException, status
from fastapi.middleware.cors import CORSMiddleware
from fastapi.staticfiles import StaticFiles
from fastapi.security import OAuth2PasswordBearer, OAuth2PasswordRequestForm
from pydantic import BaseModel, Field
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from .config import settings
from .database import Base, SessionLocal, engine, get_db
from .models import AuditLog, Ticket, TicketMessage, User
from .schemas import TicketCreate, TicketOut, TicketUpdate, TokenOut, UserCreate, UserOut
from .security import create_access_token, decode_access_token, hash_password, verify_password


@asynccontextmanager
async def lifespan(_: FastAPI):
    Base.metadata.create_all(bind=engine)
    if settings.bootstrap_admin_email and settings.bootstrap_admin_password:
        with SessionLocal() as db:
            email = settings.bootstrap_admin_email.lower().strip()
            existing = db.scalar(select(User).where(User.email == email))
            if not existing:
                db.add(User(email=email, display_name="ZENTRIX Administrator",
                            password_hash=hash_password(settings.bootstrap_admin_password), role="admin"))
                db.commit()
    yield


app = FastAPI(title=settings.app_name, version="0.2.0", lifespan=lifespan)
app.add_middleware(CORSMiddleware, allow_origins=settings.allowed_origins,
                   allow_credentials=True, allow_methods=["GET", "POST", "PATCH", "OPTIONS"],
                   allow_headers=["Authorization", "Content-Type"])
oauth2_scheme = OAuth2PasswordBearer(tokenUrl="/api/auth/token")


def current_user(token: Annotated[str, Depends(oauth2_scheme)],
                 db: Annotated[Session, Depends(get_db)]) -> User:
    subject = decode_access_token(token)
    if subject is None:
        raise HTTPException(status_code=401, detail="Invalid or expired token")
    user = db.get(User, int(subject)) if subject.isdigit() else None
    if user is None:
        raise HTTPException(status_code=401, detail="User not found")
    return user


def staff_user(user: Annotated[User, Depends(current_user)]) -> User:
    if user.role not in {"staff", "admin"}:
        raise HTTPException(status_code=403, detail="Staff access required")
    return user


def admin_user(user: Annotated[User, Depends(current_user)]) -> User:
    if user.role != "admin":
        raise HTTPException(status_code=403, detail="Administrator access required")
    return user


class ReplyCreate(BaseModel):
    body: str = Field(min_length=1, max_length=10000)


class RoleUpdate(BaseModel):
    role: str = Field(pattern="^(user|staff|admin)$")


def write_audit(db: Session, actor: User, action: str, target_type: str, target_id: int, details: str = ""):
    db.add(AuditLog(actor_id=actor.id, action=action, target_type=target_type,
                    target_id=target_id, details=details[:2000]))


@app.get("/api/health")
def health():
    return {"status": "ok", "service": "zentrix-support", "version": "0.2.0"}


@app.post("/api/auth/register", response_model=UserOut, status_code=201)
def register(payload: UserCreate, db: Annotated[Session, Depends(get_db)]):
    email = str(payload.email).lower()
    if db.scalar(select(User).where(User.email == email)):
        raise HTTPException(status_code=409, detail="Email is already registered")
    user = User(email=email, display_name=payload.display_name.strip(),
                password_hash=hash_password(payload.password), role="user")
    db.add(user)
    db.commit()
    db.refresh(user)
    return user


@app.post("/api/auth/token", response_model=TokenOut)
def login(form: Annotated[OAuth2PasswordRequestForm, Depends()],
          db: Annotated[Session, Depends(get_db)]):
    user = db.scalar(select(User).where(User.email == form.username.lower().strip()))
    if user is None or not verify_password(form.password, user.password_hash):
        raise HTTPException(status_code=401, detail="Incorrect email or password")
    return TokenOut(access_token=create_access_token(str(user.id)))


@app.get("/api/auth/me", response_model=UserOut)
def me(user: Annotated[User, Depends(current_user)]):
    return user


@app.get("/api/tickets", response_model=list[TicketOut])
def list_tickets(user: Annotated[User, Depends(current_user)],
                 db: Annotated[Session, Depends(get_db)]):
    query = select(Ticket).order_by(Ticket.updated_at.desc())
    if user.role not in {"staff", "admin"}:
        query = query.where(Ticket.owner_id == user.id)
    return list(db.scalars(query).all())


@app.post("/api/tickets", response_model=TicketOut, status_code=201)
def create_ticket(payload: TicketCreate, user: Annotated[User, Depends(current_user)],
                  db: Annotated[Session, Depends(get_db)]):
    ticket = Ticket(subject=payload.subject.strip(), message=payload.message.strip(),
                    priority=payload.priority, owner_id=user.id)
    db.add(ticket)
    db.commit()
    db.refresh(ticket)
    return ticket


@app.patch("/api/tickets/{ticket_id}", response_model=TicketOut)
def update_ticket(ticket_id: int, payload: TicketUpdate,
                  actor: Annotated[User, Depends(staff_user)],
                  db: Annotated[Session, Depends(get_db)]):
    ticket = db.get(Ticket, ticket_id)
    if ticket is None:
        raise HTTPException(status_code=404, detail="Ticket not found")
    old_status = ticket.status
    ticket.status = payload.status
    write_audit(db, actor, "ticket.status_changed", "ticket", ticket.id,
                f"{old_status} -> {payload.status}")
    db.commit()
    db.refresh(ticket)
    return ticket


@app.get("/api/tickets/{ticket_id}/messages")
def list_ticket_messages(ticket_id: int, user: Annotated[User, Depends(current_user)],
                         db: Annotated[Session, Depends(get_db)]):
    ticket = db.get(Ticket, ticket_id)
    if ticket is None:
        raise HTTPException(status_code=404, detail="Ticket not found")
    if user.role not in {"staff", "admin"} and ticket.owner_id != user.id:
        raise HTTPException(status_code=403, detail="Not your ticket")
    rows = db.scalars(select(TicketMessage).where(TicketMessage.ticket_id == ticket_id)
                      .order_by(TicketMessage.created_at.asc())).all()
    return [{"id": row.id, "ticket_id": row.ticket_id, "author_id": row.author_id,
             "author_name": row.author.display_name, "body": row.body,
             "created_at": row.created_at} for row in rows]


@app.post("/api/tickets/{ticket_id}/messages", status_code=201)
def create_ticket_message(ticket_id: int, payload: ReplyCreate,
                          user: Annotated[User, Depends(current_user)],
                          db: Annotated[Session, Depends(get_db)]):
    ticket = db.get(Ticket, ticket_id)
    if ticket is None:
        raise HTTPException(status_code=404, detail="Ticket not found")
    is_staff = user.role in {"staff", "admin"}
    if not is_staff and ticket.owner_id != user.id:
        raise HTTPException(status_code=403, detail="Not your ticket")
    if ticket.status == "closed":
        raise HTTPException(status_code=409, detail="Ticket is closed")
    message = TicketMessage(ticket_id=ticket.id, author_id=user.id, body=payload.body.strip())
    db.add(message)
    ticket.updated_at = func.now()
    if is_staff and ticket.status == "open":
        ticket.status = "in_progress"
    db.commit()
    db.refresh(message)
    return {"id": message.id, "ticket_id": ticket.id, "author_id": user.id,
            "author_name": user.display_name, "body": message.body, "created_at": message.created_at}


@app.get("/api/admin/overview")
def admin_overview(_: Annotated[User, Depends(staff_user)],
                   db: Annotated[Session, Depends(get_db)]):
    return {
        "tickets_total": db.scalar(select(func.count(Ticket.id))) or 0,
        "tickets_open": db.scalar(select(func.count(Ticket.id)).where(Ticket.status == "open")) or 0,
        "tickets_in_progress": db.scalar(select(func.count(Ticket.id)).where(Ticket.status == "in_progress")) or 0,
        "tickets_resolved": db.scalar(select(func.count(Ticket.id)).where(Ticket.status == "resolved")) or 0,
        "users_total": db.scalar(select(func.count(User.id))) or 0,
    }


@app.get("/api/admin/users")
def admin_users(_: Annotated[User, Depends(admin_user)],
                db: Annotated[Session, Depends(get_db)]):
    users = db.scalars(select(User).order_by(User.created_at.desc()).limit(200)).all()
    return [{"id": u.id, "email": u.email, "display_name": u.display_name,
             "role": u.role, "created_at": u.created_at} for u in users]


@app.patch("/api/admin/users/{user_id}/role")
def change_user_role(user_id: int, payload: RoleUpdate,
                     actor: Annotated[User, Depends(admin_user)],
                     db: Annotated[Session, Depends(get_db)]):
    target = db.get(User, user_id)
    if target is None:
        raise HTTPException(status_code=404, detail="User not found")
    if target.id == actor.id and payload.role != "admin":
        raise HTTPException(status_code=409, detail="You cannot remove your own administrator role")
    if target.role == "admin" and payload.role != "admin":
        admins = db.scalar(select(func.count(User.id)).where(User.role == "admin")) or 0
        if admins <= 1:
            raise HTTPException(status_code=409, detail="At least one administrator must remain")
    old_role = target.role
    target.role = payload.role
    write_audit(db, actor, "user.role_changed", "user", target.id, f"{old_role} -> {payload.role}")
    db.commit()
    return {"id": target.id, "role": target.role}


@app.get("/api/admin/audit")
def admin_audit(_: Annotated[User, Depends(admin_user)],
                db: Annotated[Session, Depends(get_db)]):
    rows = db.scalars(select(AuditLog).order_by(AuditLog.created_at.desc()).limit(100)).all()
    return [{"id": row.id, "actor": row.actor.display_name, "action": row.action,
             "target_type": row.target_type, "target_id": row.target_id,
             "details": row.details, "created_at": row.created_at} for row in rows]


frontend_dir = Path(__file__).resolve().parents[2] / "frontend"
app.mount("/", StaticFiles(directory=frontend_dir, html=True), name="frontend")
