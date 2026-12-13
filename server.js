require('dotenv').config();
const express = require('express');
const mysql = require('mysql2/promise');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const nodemailer = require('nodemailer');
const path = require('path');
const multer = require('multer'); 
const cookieParser = require('cookie-parser');
const fs = require('fs');

const app = express();
const upload = multer(); // Инициализация multer

// Middleware
app.use(express.static(path.join(__dirname, 'public')));
app.use(express.json());
app.use(cookieParser());

// Обработка обычных форм ИЛИ multipart-форм (для загрузки файлов)
app.use(upload.none()); 

// Маршрут для отдачи статических изображений из папки public/images
app.get('/images/:filename', (req, res) => {
    const { filename } = req.params;
    
    // Проверка на попытку выйти за пределы папки images
    if (!filename || filename.includes('..') || filename.includes('/')) {
        return res.status(400).json({ message: 'Некорректное имя файла' });
    }

    const filePath = path.join(__dirname, 'public', 'images', filename);
    
    // Проверяем, существует ли файл
    fs.access(filePath, fs.constants.F_OK, (err) => {
        if (err) {
            return res.status(404).json({ message: 'Файл не найден' });
        }
        
        // Определяем MIME-тип по расширению
        const ext = path.extname(filename).toLowerCase();
        let contentType = 'application/octet-stream';
        
        switch(ext) {
            case '.png':  contentType = 'image/png'; break;
        }
        // Отправляем файл клиенту
        res.sendFile(filePath);
    });
});
// Подключение к базе данных
let db;
async function connectDB() {
    try {
        db = await mysql.createConnection({
            host: process.env.DB_HOST,
            user: process.env.DB_USER,
            password: process.env.DB_PASSWORD,
            database: process.env.DB_NAME
        });
        console.log('Подключено к MySQL');
        
        // Создаем таблицу пользователей
        await db.execute(`
            CREATE TABLE IF NOT EXISTS users (
                id INT AUTO_INCREMENT PRIMARY KEY,
                email VARCHAR(255) UNIQUE NOT NULL,
                password_hash VARCHAR(255) NOT NULL,
                name VARCHAR(100),
                created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
            )
        `);
        
        // Таблица жалоб
        await db.execute(`
            CREATE TABLE IF NOT EXISTS complaints (
                id INT AUTO_INCREMENT PRIMARY KEY,
                user_id INT,
                surname VARCHAR(100) NOT NULL,
                name VARCHAR(100) NOT NULL,
                patronymic VARCHAR(100),
                phone VARCHAR(20) NOT NULL,
                email VARCHAR(255) NOT NULL,
                policy VARCHAR(50),
                region VARCHAR(100) NOT NULL,
                address TEXT,
                org_name VARCHAR(255) NOT NULL,
                doctor_fio VARCHAR(255),
                event_date DATE NOT NULL,
                help_type ENUM('Амбулаторная', 'Стационарная', 'Скорая помощь') NOT NULL,
                category VARCHAR(100),
                message TEXT NOT NULL,
                requirements TEXT,
                answer_method ENUM('email', 'mail') NOT NULL,
                status ENUM('new', 'in_progress', 'resolved') DEFAULT 'new',
                created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
                FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE SET NULL
            )
        `);
    } catch (err) {
        console.error('Ошибка подключения к БД:', err);
        process.exit(1);
    }
}
connectDB();

// Настройка почты через Nodemailer
let transporter;
async function setupMailer() {
    try {
        transporter = nodemailer.createTransport({
            host: process.env.SMTP_HOST,
            port: parseInt(process.env.SMTP_PORT),
            secure: false,
            auth: {
                user: process.env.SMTP_USER,
                pass: process.env.SMTP_PASS
            }
        });
        await transporter.verify();
        console.log('Почта настроена');
    } catch (err) {
        console.error('Ошибка настройки почты:', err);
    }
}
setupMailer();

// Проверка токена
function authenticateToken(req, res, next) {
    const token = req.cookies.token || req.headers['authorization']?.split(' ')[1];
    if (!token) return res.redirect('/auth');

    jwt.verify(token, process.env.JWT_SECRET, (err, user) => {
        if (err) {
            res.clearCookie('token');
            return res.redirect('/auth');
        }
        req.user = user;
        next();
    });
}

// Регистрация пользователя
app.post('/api/register', async (req, res) => {
    const { email, password, confirm } = req.body;
    if (!email || !password || !confirm) return res.status(400).json({ message: 'Заполните все поля' });
    if (password !== confirm) return res.status(400).json({ message: 'Пароли не совпадают' });

    try {
        const [existing] = await db.execute('SELECT * FROM users WHERE email = ?', [email]);
        if (existing.length > 0) return res.status(400).json({ message: 'Пользователь уже существует' });

        const salt = await bcrypt.genSalt(10);
        const passwordHash = await bcrypt.hash(password, salt);

        await db.execute(
            'INSERT INTO users (email, password_hash, name) VALUES (?, ?, ?)',
            [email, passwordHash, email.split('@')[0]]
        );
        res.json({ message: 'Регистрация успешна!' });
    } catch (err) {
        console.error(err);
        res.status(500).json({ message: 'Ошибка сервера' });
    }
});

// Авторизация пользователя
app.post('/api/login', async (req, res) => {
    const { email, password } = req.body;
    try {
        const [users] = await db.execute('SELECT * FROM users WHERE email = ?', [email]);
        if (users.length === 0) return res.status(400).json({ message: 'Неверный email или пароль' });

        const user = users[0];
        const isMatch = await bcrypt.compare(password, user.password_hash);
        if (!isMatch) return res.status(400).json({ message: 'Неверный email или пароль' });

        const token = jwt.sign({ id: user.id, email: user.email }, process.env.JWT_SECRET, { expiresIn: '7d' });
        res.cookie('token', token, { httpOnly: true, maxAge: 7 * 24 * 60 * 60 * 1000 });
        res.json({ message: 'Вход выполнен успешно' });
    } catch (err) {
        console.error(err);
        res.status(500).json({ message: 'Ошибка сервера' });
    }
});

// Выход из системы
app.post('/api/logout', (req, res) => {
    res.clearCookie('token');
    res.json({ message: 'Вы вышли из системы' });
});

// Отправка жалобы на почту
app.post('/api/send-complaint', async (req, res) => {
    if (!transporter) return res.status(500).json({ message: 'Сервис почты недоступен' });

    const data = req.body; // Теперь данные формы доступны!
    
    let text = `НОВАЯ ЖАЛОБА ОТ ЗАСТРАХОВАННОГО ЛИЦА\n\n`;
    text += `Данные заявителя:\nФИО: ${data.surname} ${data.name} ${data.patronymic}\nТелефон: ${data.phone}\nEmail: ${data.email}\nПолис ОМС: ${data.policy}\nРегион: ${data.region}\nАдрес: ${data.address}\n\n`;
    text += `Медицинская организация: ${data.org_name}\nВрач: ${data.doctor_fio || 'Не указан'}\nДата события: ${data.event_date}\nВид помощи: ${data.help_type}\nКатегория обращения: ${data.category}\n\n`;
    text += `Суть обращения:\n${data.message}\n\n`;
    text += `Требования:\n`;
    if (Array.isArray(data.requirements)) {
        data.requirements.forEach(req => text += `- ${req}\n`);
    } else if (typeof data.requirements === 'string') {
        text += `${data.requirements}\n`;
    }
    text += `\nСпособ получения ответа: ${data.answer_method === 'email' ? 'На электронную почту' : 'Заказным письмом'}\n`;

    const mailOptions = {
        from: `"РЕСО-Мед Жалобы" <${process.env.SMTP_USER}>`,
        to: process.env.ADMIN_EMAIL,
        subject: `Жалоба от застрахованного лица: ${data.surname} ${data.name}`,
        text: text
    };

    try {
        await transporter.sendMail(mailOptions);
        res.json({ success: true, message: 'Жалоба успешно отправлена!' });
    } catch (error) {
        console.error('Ошибка отправки письма:', error);
        res.status(500).json({ success: false, message: 'Ошибка при отправке письма' });
    }
});

// Маршруты страниц
app.get('/', authenticateToken, (req, res) => {
    res.sendFile(path.join(__dirname, 'public', 'one.html'));
});

app.get('/complaint', authenticateToken, (req, res) => {
    res.sendFile(path.join(__dirname, 'public', 'complaint.html'));
});

app.get('/auth', (req, res) => {
    res.sendFile(path.join(__dirname, 'public', 'register.html'));
});

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => {
    console.log(`Сервер запущен на порту ${PORT}`);
});