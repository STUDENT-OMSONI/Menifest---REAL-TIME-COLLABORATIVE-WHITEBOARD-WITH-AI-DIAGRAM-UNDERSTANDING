"""Sample boards used by the 'Load example' menu and by the tests."""

def _arrow(i, frm, to, x1, y1, x2, y2, text="", head=False):
    return {"id": i, "type": "arrow", "from": frm, "to": to, "x1": x1, "y1": y1,
            "x2": x2, "y2": y2, "head": head, "text": text}


ER_UNIVERSITY = [
    {"id": "dept", "type": "rect", "x": 60, "y": 60, "w": 190, "h": 110,
     "text": "Department\ndept_id (PK)\nname"},
    {"id": "course", "type": "rect", "x": 500, "y": 60, "w": 190, "h": 128,
     "text": "Course\ncourse_id (PK)\ntitle\ncredits"},
    {"id": "student", "type": "rect", "x": 60, "y": 340, "w": 190, "h": 152,
     "text": "Student\nstudent_id (PK)\nfull_name\nemail\nenrolled_on: date"},
    {"id": "offers", "type": "diamond", "x": 295, "y": 70, "w": 150, "h": 90, "text": "offers"},
    {"id": "enrolls", "type": "diamond", "x": 470, "y": 330, "w": 150, "h": 100, "text": "enrolls in"},
    {"id": "grade", "type": "ellipse", "x": 690, "y": 345, "w": 120, "h": 64, "text": "grade"},
    _arrow("a1", "dept", "offers", 250, 115, 295, 115, "1"),
    _arrow("a2", "offers", "course", 445, 115, 500, 125, "N"),
    _arrow("a3", "student", "enrolls", 250, 405, 470, 380, "N"),
    _arrow("a4", "enrolls", "course", 545, 330, 595, 190, "M"),
    _arrow("a5", "enrolls", "grade", 620, 380, 690, 377),
]

FLOW_COUNTDOWN = [
    {"id": "s", "type": "terminator", "x": 300, "y": 30, "w": 160, "h": 56, "text": "Start"},
    {"id": "r", "type": "rect", "x": 290, "y": 130, "w": 180, "h": 64, "text": "Read n"},
    {"id": "d", "type": "diamond", "x": 285, "y": 245, "w": 190, "h": 110, "text": "n > 0?"},
    {"id": "p", "type": "rect", "x": 570, "y": 262, "w": 180, "h": 64, "text": "Print n"},
    {"id": "m", "type": "rect", "x": 570, "y": 380, "w": 180, "h": 64, "text": "n = n - 1"},
    {"id": "e", "type": "terminator", "x": 300, "y": 430, "w": 160, "h": 56, "text": "End"},
    _arrow("f1", "s", "r", 380, 86, 380, 130, "", True),
    _arrow("f2", "r", "d", 380, 194, 380, 245, "", True),
    _arrow("f3", "d", "p", 475, 300, 570, 294, "Yes", True),
    _arrow("f4", "p", "m", 660, 326, 660, 380, "", True),
    _arrow("f5", "m", "d", 570, 412, 430, 340, "", True),
    _arrow("f6", "d", "e", 380, 355, 380, 430, "No", True),
]

SAMPLES = {
    "er": {"title": "University enrolment (ER)", "shapes": ER_UNIVERSITY},
    "flowchart": {"title": "Countdown loop (flowchart)", "shapes": FLOW_COUNTDOWN},
}
