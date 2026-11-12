"""apps/api/models/teacher_profile.py
TeacherProfile ORM model (1:1 with a teacher User) and the shared default-profile builder.
"""
import json
from datetime import datetime

from database import Base, Column, DateTime, ForeignKey, Integer, String, Text

DEFAULT_TEACHER_PROFILE_ID = "teacher-1"
DEFAULT_TEACHER_USER_ID = "usr-teacher"


class TeacherProfileModel(Base):
    __tablename__ = "teacher_profiles"

    id = Column(String(), primary_key=True, index=True)
    user_id = Column(
        String(),
        foreign_key=ForeignKey("users.id", ondelete="CASCADE"),
        nullable=False,
        unique=True,
        index=True,
    )
    name = Column(String(), nullable=False, default="")
    english_name = Column(String(), nullable=False, default="")
    title = Column(String(), nullable=False, default="")
    quote = Column(Text(), nullable=False, default="")
    bio = Column(Text(), nullable=False, default="")
    avatar_initials = Column(String(), nullable=False, default="")
    years_of_experience = Column(Integer(), nullable=False, default=0)
    total_students_taught = Column(Integer(), nullable=False, default=0)
    credentials_json = Column(Text(), nullable=False, default="[]")
    specialties_json = Column(Text(), nullable=False, default="[]")
    philosophy_points_json = Column(Text(), nullable=False, default="[]")
    timeline_json = Column(Text(), nullable=False, default="[]")
    showcase_classes_json = Column(Text(), nullable=False, default="[]")
    studio_location = Column(String(), nullable=False, default="")
    contact_note = Column(Text(), nullable=False, default="")
    created_at = Column(DateTime(), default=lambda: datetime.now().isoformat(), nullable=False)
    updated_at = Column(DateTime(), default=lambda: datetime.now().isoformat(), nullable=False)


def _dump(items: list) -> str:
    return json.dumps(items, ensure_ascii=False)


def build_default_teacher_profile(user_id: str = DEFAULT_TEACHER_USER_ID) -> TeacherProfileModel:
    """Build the default Cynthia Lin profile (mirrors BalletStateService.getDefaultTeacherProfile())."""
    return TeacherProfileModel(
        id=DEFAULT_TEACHER_PROFILE_ID,
        user_id=user_id,
        name="林映璇",
        english_name="Cynthia Lin",
        title="Triple-D 芭蕾藝術總監 / 首席導師",
        quote="芭蕾不是少數人的特權，而是每個人傾聽身體、重塑優雅的溫柔途徑。",
        bio=(
            "畢業於英國皇家舞蹈學院 (RAD)，曾任職於歐洲知名芭蕾舞團。擁有超過 15 年的專業演出與成人芭蕾教學經驗。"
            "深信成人學習芭蕾重在肌肉控制、脊椎延伸與身心平衡，致力於打造溫暖、嚴謹且無壓力的成人芭蕾學習空間。"
        ),
        avatar_initials="CL",
        years_of_experience=15,
        total_students_taught=380,
        credentials_json=_dump([
            "英國皇家舞蹈學院 RAD 註冊教師 (RTS)",
            "美國芭蕾舞劇院 ABT® 認證國家培訓導師",
            "Pilates 核心皮拉提斯國際墊上與器械認證",
        ]),
        specialties_json=_dump([
            "成人初階芭蕾體態塑造",
            "足尖技巧 (Pointe Work) 安全引導",
            "古典芭蕾經典變奏詮釋",
            "筋膜伸展與傷後修復訓練",
        ]),
        philosophy_points_json=_dump([
            {
                "title": "精準肌群認知與安全第一",
                "description": "強調關節中立位與深層核心發力，讓每位學員在無傷的前提下穩健進步。",
            },
            {
                "title": "動作背後的音樂呼吸",
                "description": "引導學員感受節拍與旋律中的留白，將芭蕾技巧轉化為身體自然的抒情流動。",
            },
            {
                "title": "個人節奏的優雅累積",
                "description": "不盲目追求開度與軟度，而是專注於自身極限內的延伸、控制與專注之美。",
            },
        ]),
        timeline_json=_dump([
            {
                "year": "2022 - 迄今",
                "title": "創辦人兼藝術總監",
                "organization": "Triple-D 芭蕾 (TDB)",
                "description": "深耕台北成人芭蕾精緻小班教學，創立美姿體雕與足尖技巧體系。",
            },
            {
                "year": "2016 - 2021",
                "title": "資深客席芭蕾導師",
                "organization": "當代舞蹈藝術中心",
                "description": "主持 RAD 檢定輔導班與成人芭蕾推廣工作坊，累積數百位學員教學口碑。",
            },
            {
                "year": "2012 - 2015",
                "title": "獨舞者 / 群舞團員",
                "organization": "歐洲市立芭蕾舞團",
                "description": "參與《天鵝湖》、《胡桃鉗》、《吉賽兒》等多齣古典全本舞劇巡演。",
            },
            {
                "year": "2011",
                "title": "芭蕾教育學士榮譽畢業",
                "organization": "英國皇家舞蹈學院 (RAD)",
                "description": "主修古典芭蕾教學法與解剖力學，獲頒 Distinction 榮譽認證。",
            },
        ]),
        showcase_classes_json=_dump([
            {
                "id": "showcase-1",
                "title": "成人優雅芭蕾美姿體雕班",
                "level": "初階 / 基礎",
                "schedule": "每週六 14:00 - 15:30",
                "focusPoints": ["把桿基本動作 (Plié & Tendu)", "核心背肌收緊與肩頸延伸", "柔和音樂律動組合"],
            },
            {
                "id": "showcase-2",
                "title": "成人芭蕾足尖技巧進階班",
                "level": "中階 / 進階",
                "schedule": "每週四 19:30 - 21:00",
                "focusPoints": ["踝關節力量與足弓推力", "中間小跳與旋轉重心轉換", "經典變奏劇目實作"],
            },
        ]),
        studio_location="敦南日光舞蹈排練室（台北市大安區敦化南路一段）",
        contact_note="專屬一對一評估或課程諮詢，請洽課堂現場助教或於官方 LINE@ 留言預約。",
    )
